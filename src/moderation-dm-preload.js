// Send moderation notices to users by DM after a successful moderation action.
// This source-loader patch avoids rewriting the bot's existing command handlers.
const fs = require("node:fs");
const path = require("node:path");
const discord = require("discord.js");
const originalJsLoader = require.extensions[".js"];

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
  const embed = new discord.EmbedBuilder().setColor(action === "mute" ? 0xed4245 : 0x5865f2)
    .setTitle(titles[action] || `Acción de moderación en ${guildName}`)
    .addFields(
      { name: "Quién lo hizo", value: `${moderator} (${moderator.tag || moderator.username})`, inline: false },
      { name: "Razón", value: String(reason || "Sin razón especificada").slice(0, 1000), inline: false }
    ).setTimestamp();
  if (duration) embed.addFields({ name: "Tiempo", value: duration, inline: false });
  try {
    await user.send({ embeds: [embed] });
  } catch (error) {
    // DMs may be closed or blocked; do not cancel a successfully completed action.
    console.warn(`No se pudo enviar DM de ${action} a ${user.id}: ${error.message}`);
  }
}

require.extensions[".js"] = function loadWithModerationDM(module, filename) {
  const basename = path.basename(filename);
  if (basename !== "index.js" && basename !== "mute-preload.js") return originalJsLoader(module, filename);
  let source = fs.readFileSync(filename, "utf8");
  const helperSource = `\n// Inserted by moderation-dm-preload.js\nconst { sendModerationDM, durationLabel } = require("./moderation-dm-preload.js");\n`;

  if (basename === "index.js") {
    if (!source.includes('const readers = new Map();')) {
      throw new Error("No se encontró el punto de inserción de avisos de moderación en index.js");
    }
    source = source.replace('const readers = new Map();', `const readers = new Map();${helperSource}`);

    const slashActions = `if (ban) await interaction.guild.members.ban(user.id, { reason });
      else if (member) await member.kick(reason);
      else throw new Error("El usuario no es miembro de este servidor.");`;
    const slashActionsPatched = `if (ban) {
        await interaction.guild.members.ban(user.id, { reason });
        await sendModerationDM(user, interaction.guild.name, interaction.user, "ban", reason);
      } else if (member) {
        await member.kick(reason);
        await sendModerationDM(user, interaction.guild.name, interaction.user, "kick", reason);
      } else {
        throw new Error("El usuario no es miembro de este servidor.");
      }`;
    if (!source.includes(slashActions)) throw new Error("No se encontró el handler de ban/kick con slash en index.js");
    source = source.replace(slashActions, slashActionsPatched);

    const prefixActions = `if (ban) await message.guild.members.ban(target.id, { reason: args.join(" ") || \`Por \${message.author.tag}\` });
      else if (member) await member.kick(args.join(" ") || \`Por \${message.author.tag}\`);
      else return message.reply({ embeds: [makeEmbed("Error", "El usuario ya no está en el servidor.", COLORS.error)] });`;
    const prefixActionsPatched = `const actionReason = args.join(" ").trim() || \`Por \${message.author.tag}\`;
      if (ban) {
        await message.guild.members.ban(target.id, { reason: actionReason });
        await sendModerationDM(target, message.guild.name, message.author, "ban", actionReason);
      } else if (member) {
        await member.kick(actionReason);
        await sendModerationDM(target, message.guild.name, message.author, "kick", actionReason);
      } else {
        return message.reply({ embeds: [makeEmbed("Error", "El usuario ya no está en el servidor.", COLORS.error)] });
      }`;
    if (!source.includes(prefixActions)) throw new Error("No se encontró el handler de ban/kick por prefijo en index.js");
    source = source.replace(prefixActions, prefixActionsPatched);
  }

  if (basename === "mute-preload.js") {
    const slashMute = `await applyMute(member, durationMs, reason);
          const until = Math.floor((Date.now() + durationMs) / 1000);`;
    const slashMutePatched = `await applyMute(member, durationMs, reason);
          await sendModerationDM(user, interaction.guild.name, interaction.user, "mute", reason, durationLabel(durationMs));
          const until = Math.floor((Date.now() + durationMs) / 1000);`;
    if (!source.includes(slashMute)) throw new Error("No se encontró el mute slash para añadir notificación DM");
    source = source.replace(slashMute, slashMutePatched);

    const prefixMute = `await applyMute(member, durationMs, reason);
          const until = Math.floor((Date.now() + durationMs) / 1000);`;
    const prefixMutePatched = `await applyMute(member, durationMs, reason);
          await sendModerationDM(member.user, message.guild.name, message.author, "mute", reason, durationLabel(durationMs));
          const until = Math.floor((Date.now() + durationMs) / 1000);`;
    if (!source.includes(prefixMute)) throw new Error("No se encontró el mute por prefijo para añadir notificación DM");
    source = source.replace(prefixMute, prefixMutePatched);

    if (!source.includes('const { Client, EmbedBuilder, PermissionFlagsBits, REST } = require("discord.js");')) {
      throw new Error("No se encontró el encabezado de mute-preload.js");
    }
    source = source.replace('const { Client, EmbedBuilder, PermissionFlagsBits, REST } = require("discord.js");',
      `const { Client, EmbedBuilder, PermissionFlagsBits, REST } = require("discord.js");${helperSource}`);
  }

  module._compile(source, filename);
};

module.exports = { sendModerationDM, durationLabel };
