// Moderation DM preload: tolerant startup and direct event listeners.
const discord = require("discord.js");
const { PermissionFlagsBits, EmbedBuilder } = discord;

function durationLabel(milliseconds) {
  const totalMinutes = Math.max(1, Math.ceil(milliseconds / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days) parts.push(`${days} ${days === 1 ? "día" : "días"}`);
  if (hours) parts.push(`${hours} ${hours === 1 ? "hora" : "horas"}`);
  if (minutes) parts.push(`${minutes} ${minutes === 1 ? "minuto" : "minutos"}`);
  return parts.join(" ");
}

async function sendModerationDM(user, guildName, moderator, action, reason, duration) {
  const titles = {
    ban: `Has sido baneado en ${guildName}`,
    kick: `Has sido expulsado en ${guildName}`,
    mute: `Has sido muteado en ${guildName}`
  };
  const embed = new EmbedBuilder().setColor(action === "mute" ? 0xed4245 : 0x5865f2)
    .setTitle(titles[action] || `Acción de moderación en ${guildName}`)
    .addFields(
      { name: "Quién lo hizo", value: `${moderator.tag || moderator.username || moderator.toString()}`, inline: false },
      { name: "Razón", value: String(reason || "Sin razón especificada").slice(0, 1000), inline: false }
    ).setTimestamp();
  if (duration) embed.addFields({ name: "Tiempo", value: duration, inline: false });
  try { await user.send({ embeds: [embed] }); }
  catch (error) { console.warn(`No se pudo enviar DM de ${action} a ${user.id}: ${error.message}`); }
}

const originalLogin = discord.Client.prototype.login;
discord.Client.prototype.login = function moderationDMLogin(...args) {
  if (!this.__moderationDMListenerInstalled) {
    this.__moderationDMListenerInstalled = true;
    this.on("guildBanAdd", async (ban) => {
      try {
        let reason = "Sin razón especificada";
        let moderator = ban.guild.members.me;
        try {
          const audit = await ban.guild.fetchAuditLogs({ type: 22, limit: 5 });
          const entry = audit.entries.find((item) => item.target?.id === ban.user.id);
          if (entry) { reason = entry.reason || reason; moderator = entry.executor || moderator; }
        } catch (_) {}
        await sendModerationDM(ban.user, ban.guild.name, moderator, "ban", reason);
      } catch (error) { console.warn("No se pudo preparar el DM de ban:", error.message); }
    });

    this.on("guildMemberRemove", async (member) => {
      if (!member?.guild) return;
      try {
        const audit = await member.guild.fetchAuditLogs({ type: 20, limit: 5 });
        const entry = audit.entries.find((item) =>
          item.target?.id === member.id && Date.now() - item.createdTimestamp < 15_000
        );
        if (!entry) return;
        await sendModerationDM(member.user, member.guild.name, entry.executor, "kick", entry.reason || "Sin razón especificada");
      } catch (_) {}
    });

    this.on("guildMemberUpdate", async (oldMember, newMember) => {
      const before = oldMember.communicationDisabledUntilTimestamp;
      const after = newMember.communicationDisabledUntilTimestamp;
      if (!after || after <= Date.now() || (before && before === after)) return;
      try {
        const audit = await newMember.guild.fetchAuditLogs({ type: 24, limit: 5 });
        const entry = audit.entries.find((item) =>
          item.target?.id === newMember.id && Date.now() - item.createdTimestamp < 15_000
        );
        const moderator = entry?.executor || newMember.guild.members.me;
        const reason = entry?.reason || "Sin razón especificada";
        const duration = durationLabel(after - Date.now());
        await sendModerationDM(newMember.user, newMember.guild.name, moderator, "mute", reason, duration);
      } catch (_) {}
    });
  }
  return originalLogin.apply(this, args);
};

module.exports = { sendModerationDM, durationLabel };
