const { SlashCommandBuilder } = require('discord.js');
const historyManager = require('../structures/HistoryManager');
const settingsManager = require('../structures/SettingsManager');
const { createContext } = require('../utils/commandHelper');
const { CUSTOM_EMOJIS, EMOJI_TAG, formatMarkdownTitle } = require('../utils/embed');
const { getActiveTunnelUrl } = require('../utils/statusNotifier');
const { signTunnelUrl } = require('../utils/tokenHelper');
const config = require('../config');

module.exports = {
  name: 'top',
  aliases: ['leaderboard', 'bxh', 'ranking', 'thinhhanh'],
  description: 'View the most played songs and server leaderboard',
  data: new SlashCommandBuilder()
    .setName('top')
    .setDescription('View the most played songs and server leaderboard')
    .setDescriptionLocalizations({
      vi: 'Xem bảng xếp hạng các bài hát được nghe nhiều nhất trong máy chủ'
    }),
  async execute(source, args) {
    const ctx = createContext(source, args);
    const guildId = ctx.guild.id;
    const isEn = settingsManager.get(guildId)?.language === 'en';
    const topTracks = historyManager.getTopTracks(guildId, 10) || [];

    if (topTracks.length === 0) {
      const emptyContainer = {
        type: 17,
        accent_color: 0x2B2D31,
        components: [
          {
            type: 10,
            content: isEn
              ? `### ${EMOJI_TAG.star} Server Leaderboard\nNo tracks played yet. Play some music to build the chart!`
              : `### ${EMOJI_TAG.star} Bảng Xếp Hạng — ${ctx.guild.name}\nChưa có lượt nghe nào. Hãy phát nhạc để tạo bảng xếp hạng!`
          }
        ]
      };
      return ctx.reply({ components: [emptyContainer], flags: 32768 | (ctx.isInteraction ? 64 : 0) });
    }

    const lines = topTracks.map((track, idx) => {
      const rankBadge = `\`#${idx + 1}\``;
      const count = track.playCount || 1;
      const playCountText = isEn ? `**${count}** plays` : `**${count}** lượt`;
      const title = formatMarkdownTitle(track.title || (isEn ? 'Untitled' : 'Không tên'), 52);
      const artist = track.artist && track.artist !== 'Unknown' ? ` — *${track.artist}*` : '';
      return `${rankBadge} **${title}**${artist} • ${playCountText} • \`${track.duration || '0:00'}\``;
    });

    const baseUrl = (config.webUrl || 'https://anna-music-bot-ui.pages.dev').replace(/\/$/, '');
    const tunnelUrl = getActiveTunnelUrl();
    const tunnelSig = tunnelUrl && config.webJwtSecret ? signTunnelUrl(tunnelUrl, config.webJwtSecret) : '';
    const params = [`guild=${guildId}`, 'tab=history', 'subtab=leaderboard'];
    if (tunnelUrl) {
      params.push(`tunnel=${encodeURIComponent(tunnelUrl)}`);
      if (tunnelSig) params.push(`tsig=${tunnelSig}`);
    }
    const webUrl = `${baseUrl}/?${params.join('&')}`;

    const hasValidThumb = typeof topTracks[0]?.thumbnail === 'string' && topTracks[0].thumbnail.startsWith('http');
    const headerComp = hasValidThumb
      ? {
          type: 9,
          components: [{
            type: 10,
            content: isEn
              ? `### ${EMOJI_TAG.star} Top Tracks — ${ctx.guild.name}\n${lines.join('\n')}`
              : `### ${EMOJI_TAG.star} Bảng Xếp Hạng — ${ctx.guild.name}\n${lines.join('\n')}`
          }],
          accessory: { type: 11, media: { url: topTracks[0].thumbnail } }
        }
      : {
          type: 10,
          content: isEn
            ? `### ${EMOJI_TAG.star} Top Tracks — ${ctx.guild.name}\n${lines.join('\n')}`
            : `### ${EMOJI_TAG.star} Bảng Xếp Hạng — ${ctx.guild.name}\n${lines.join('\n')}`
        };

    const container = {
      type: 17,
      accent_color: 0x2B2D31,
      components: [
        headerComp,
        { type: 14, divider: true, spacing: 1 },
        {
          type: 1,
          components: [
            {
              type: 2,
              style: 5,
              label: isEn ? 'Open Leaderboard on Web' : 'Xem BXH trên Web Player',
              emoji: CUSTOM_EMOJIS.web,
              url: webUrl
            }
          ]
        },
        {
          type: 10,
          content: isEn
            ? '-# Counted automatically after 25 seconds of playback.'
            : '-# Tự động tính lượt nghe khi phát trên 25 giây.'
        }
      ]
    };

    return ctx.reply({ components: [container], flags: 32768 });
  }
};
