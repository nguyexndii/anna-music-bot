const { SlashCommandBuilder, ComponentType } = require('discord.js');
const musicManager = require('../structures/MusicManager');
const settingsManager = require('../structures/SettingsManager');
const { fetchLyrics } = require('../utils/lyricsHelper');
const { createErrorEmbed, parseDurationToMs, CUSTOM_EMOJIS, EMOJI_TAG } = require('../utils/embed');
const { getActiveTunnelUrl } = require('../utils/statusNotifier');
const { signTunnelUrl } = require('../utils/tokenHelper');
const { createContext } = require('../utils/commandHelper');
const { t } = require('../utils/i18n');
const config = require('../config');

function paginateLyrics(text, maxLen = 3300) {
  const pages = [];
  const lines = text.split('\n');
  let buf = '';
  for (const line of lines) {
    if ((buf.length + line.length + 1) > maxLen && buf.length > 0) {
      pages.push(buf.trim());
      buf = line;
    } else {
      buf += (buf ? '\n' : '') + line;
    }
  }
  if (buf.trim()) pages.push(buf.trim());
  return pages.length > 0 ? pages : [text.slice(0, maxLen)];
}

module.exports = {
  name: 'lyrics',
  aliases: ['ly', 'lyric', 'loibaihat', 'loi'],
  description: 'Display synchronized song lyrics from Spotify/Musixmatch',
  data: new SlashCommandBuilder()
    .setName('lyrics')
    .setDescription('Display synchronized song lyrics from Spotify/Musixmatch')
    .setDescriptionLocalizations({
      vi: 'Hiển thị lời bài hát (Lyrics) chuẩn xác từ Spotify/Musixmatch'
    })
    .addStringOption(opt =>
      opt
        .setName('song')
        .setDescription('Song title to search lyrics for (leave empty for current song)')
        .setDescriptionLocalizations({
          vi: 'Tên bài hát cần tra cứu lời (để trống để xem bài đang phát)'
        })
        .setRequired(false)
    ),
  async execute(source, args) {
    const ctx = createContext(source, args);
    const guildId = ctx.guild.id;
    const isEn = settingsManager.get(guildId)?.language === 'en';

    const queue = musicManager.get(guildId);
    let targetTitle = '';
    let targetArtist = '';
    let targetDurationMs = 0;
    let targetUrl = null;

    const queryInput = ctx.options.getString('song') || ctx.options.getString('query');
    if (queryInput) {
      targetTitle = queryInput.trim();
    } else if (args && args.length > 0) {
      targetTitle = args.join(' ');
    } else if (queue && queue.currentSong) {
      targetTitle = queue.currentSong.title;
      targetArtist = queue.currentSong.author || queue.currentSong.artist || '';
      targetDurationMs = queue.currentSong.durationMs || (queue.currentSong.duration ? parseDurationToMs(queue.currentSong.duration) : 0);
      targetUrl = queue.currentSong.url || null;
    } else {
      const prompt = isEn
        ? 'Enter a song name or play a track first. Example: `/lyrics stay`'
        : 'Nhập tên bài hát hoặc phát nhạc trước. Ví dụ: `/lyrics có em`';
      return ctx.reply({ content: prompt, flags: 64 });
    }

    if (targetArtist === 'YouTube Music' || targetArtist === 'YouTube' || targetArtist === 'Unknown') {
      targetArtist = '';
    }

    await ctx.deferReply();

    try {
      const layers = settingsManager.get(guildId).lyricsLayers;
      const result = await fetchLyrics(targetTitle, targetArtist, targetDurationMs, targetUrl, layers, guildId);

      if (!result || !result.lyrics) {
        return ctx.editReply({
          embeds: [createErrorEmbed(t(guildId, 'commands.lyrics_not_found', { title: targetTitle }))]
        });
      }

      const pages = paginateLyrics(result.lyrics.trim(), 3300);
      let currentPage = 0;

      const baseUrl = (config.webUrl || 'https://anna-music-bot-ui.pages.dev').replace(/\/$/, '');
      const tunnelUrl = getActiveTunnelUrl();
      const tunnelSig = tunnelUrl && config.webJwtSecret ? signTunnelUrl(tunnelUrl, config.webJwtSecret) : '';
      const params = [`guild=${guildId}`, 'tab=lyrics'];
      if (tunnelUrl) {
        params.push(`tunnel=${encodeURIComponent(tunnelUrl)}`);
        if (tunnelSig) params.push(`tsig=${tunnelSig}`);
      }
      const karaokeUrl = `${baseUrl}/?${params.join('&')}`;

      const buildLyricsContainer = (pageIdx, disabled = false) => {
        const title = isEn
          ? `${EMOJI_TAG.lyrics} Lyrics • ${result.title || targetTitle}`
          : `${EMOJI_TAG.lyrics} Lời Bài Hát • ${result.title || targetTitle}`;
        const pageSuffix = pages.length > 1 ? ` (${pageIdx + 1}/${pages.length})` : '';
        const buttons = [];
        if (pages.length > 1) {
          buttons.push(
            { type: 2, style: 2, custom_id: 'lyrics_prev', label: isEn ? 'Prev' : 'Trước', emoji: CUSTOM_EMOJIS.back, disabled: disabled || pageIdx <= 0 },
            { type: 2, style: 2, custom_id: 'lyrics_next', label: isEn ? 'Next' : 'Sau', emoji: CUSTOM_EMOJIS.skip, disabled: disabled || pageIdx >= pages.length - 1 }
          );
        }
        buttons.push({
          type: 2,
          style: 5,
          label: isEn ? 'Open Web Karaoke' : 'Mở Web Karaoke',
          emoji: CUSTOM_EMOJIS.web,
          url: karaokeUrl
        });

        return {
          type: 17,
          accent_color: 0x2B2D31,
          components: [
            { type: 10, content: `### ${title}${pageSuffix}\n${pages[pageIdx]}` },
            { type: 14, divider: true, spacing: 1 },
            { type: 1, components: buttons }
          ]
        };
      };

      const msg = await ctx.editReply({
        components: [buildLyricsContainer(currentPage)],
        flags: 32768
      });

      if (pages.length > 1 && msg?.createMessageComponentCollector) {
        const collector = msg.createMessageComponentCollector({
          componentType: ComponentType.Button,
          time: 120_000
        });
        collector.on('collect', async (i) => {
          if (i.customId === 'lyrics_prev') currentPage = Math.max(0, currentPage - 1);
          else if (i.customId === 'lyrics_next') currentPage = Math.min(pages.length - 1, currentPage + 1);
          else return;
          await i.update({ components: [buildLyricsContainer(currentPage)] }).catch(() => {});
        });
        collector.on('end', async () => {
          await msg.edit({ components: [buildLyricsContainer(currentPage, true)] }).catch(() => {});
        });
      }
      return msg;
    } catch (err) {
      console.error('Lỗi khi tra cứu lyrics:', err);
      return ctx.editReply({
        embeds: [createErrorEmbed(t(guildId, 'commands.lyrics_not_found', { title: targetTitle }))]
      });
    }
  }
};
