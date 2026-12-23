const { SlashCommandBuilder } = require('discord.js');
const musicManager = require('../structures/MusicManager');
const {
  createQueueContainer,
  createErrorEmbed
} = require('../utils/embed');
const { createContext } = require('../utils/commandHelper');
const { t } = require('../utils/i18n');

module.exports = {
  name: 'queue',
  aliases: ['q', 'list', 'hangcho'],
  description: 'View current music queue',
  data: new SlashCommandBuilder()
    .setName('queue')
    .setDescription('View current music queue')
    .setDescriptionLocalizations({
      vi: 'Xem danh sách bài hát trong hàng chờ'
    }),
  async execute(source, args) {
    const ctx = createContext(source, args);
    const queue = musicManager.get(ctx.guild.id);
    if (!queue || (!queue.currentSong && queue.songs.length === 0)) {
      return ctx.reply({ embeds: [createErrorEmbed(t(ctx.guild.id, 'player.queue_empty'))], flags: 64 });
    }

    const userSongs = queue.getUserSongs ? queue.getUserSongs() : (queue.songs || []).filter(s => s && !s.is247 && s.requestedBy !== 'Auto' && s.requestedBy !== 'Auto (24/7)' && s.requestedBy !== 'Auto (24/7 Lofi)');
    const pageSize = 10;
    const totalPages = Math.max(1, Math.ceil(userSongs.length / pageSize));
    const currentPage = Math.min(Math.max(1, ctx.options.getInteger('page') || 1), totalPages);

    const queueContainer = createQueueContainer(queue, currentPage);
    const replyFlags = 32768 | (ctx.isInteraction ? 64 : 0);
    // Phân trang (queue_page_*) và xóa bài được xử lý tập trung tại events/interactionCreate.js (tránh gọi update() 2 lần)
    return ctx.reply({ components: [queueContainer], flags: replyFlags });
  }
};
