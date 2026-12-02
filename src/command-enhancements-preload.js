// Extra command features kept in a preload module so the existing bot code and
// its command handlers remain untouched. Loaded by both `npm start` and `npm run deploy`.
require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const discord = require("discord.js");
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits,
  RoleSelectMenuBuilder, StringSelectMenuBuilder, REST, Routes,
  ApplicationCommandOptionType
} = discord;

const CONFIG_PATH = path.join(process.cwd(), "autorole-config.json");
const afkUsers = new Map();
let autoroleConfigs = {};
try {
  autoroleConfigs = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") console.error("No se pudo leer autorole-config.json:", error);
}

function persistAutoroleConfigs() {
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(autoroleConfigs, null, 2)}\n`);
}

function prettyDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `hace ${seconds} ${seconds === 1 ? "segundo" : "segundos"}`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} ${hours === 1 ? "hora" : "horas"}`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `hace ${days} ${days === 1 ? "día" : "días"}`;
  const months = Math.floor(days / 30);
  return `hace ${months} ${months === 1 ? "mes" : "meses"}`;
}

function makeInfoEmbed(guild) {
  const verification = ["Ninguna", "Baja", "Media", "Alta", "Muy alta"][guild.verificationLevel] || "Desconocida";
  return new EmbedBuilder().setColor(0x5865f2).setTitle(`Información de ${guild.name}`)
    .setThumbnail(guild.iconURL({ size: 256 }))
    .addFields(
      { name: "Propietario", value: `<@${guild.ownerId}>`, inline: false },
      { name: "ID", value: guild.id, inline: true },
      { name: "Miembros", value: String(guild.memberCount), inline: true },
      { name: "Boosts", value: `${guild.premiumSubscriptionCount ?? 0} (nivel ${guild.premiumTier})`, inline: true },
      { name: "Roles", value: String(guild.roles.cache.filter((role) => role.id !== guild.id).size), inline: true },
      { name: "Canales", value: String(guild.channels.cache.size), inline: true },
      { name: "Verificación", value: verification, inline: true },
      { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
    ).setTimestamp();
}

async function sendServerInfo(target, guild) {
  const embed = makeInfoEmbed(guild);
  const components = [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId("serverinfo:select").setPlaceholder("Selecciona una sección")
    .addOptions({ label: "Servidor", value: "server" }, { label: "Roles", value: "roles" }, { label: "Emojis", value: "emojis" }))];
  if (target.reply) return target.reply({ embeds: [embed], components });
  return target.channel.send({ embeds: [embed], components });
}

function autorolePanelRows(state) {
  const roleRow = new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder()
    .setCustomId("autorole:role").setPlaceholder("Elige el rol que se asignará")
    .setMinValues(1).setMaxValues(1));
  const targetRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId("autorole:target").setPlaceholder("¿A quién se asignará el rol?")
    .addOptions(
      { label: "Miembros humanos nuevos", value: "new_members", description: "Solo personas que se unan desde ahora" },
      { label: "Bots nuevos", value: "new_bots", description: "Solo bots que se unan desde ahora" },
      { label: "Todos los miembros (excepto bots)", value: "all_members", description: "Miembros actuales y futuros; no incluye bots" }
    ));
  const enabled = Boolean(state.enabled);
  const button = new ButtonBuilder().setCustomId("autorole:toggle")
    .setLabel(enabled ? "🛑 Apagar" : "✅ Encender")
    .setStyle(enabled ? ButtonStyle.Danger : ButtonStyle.Success)
    .setDisabled(!enabled && (!state.roleId || !state.target));
  const buttonRow = new ActionRowBuilder().addComponents(button);
  return [roleRow, targetRow, buttonRow];
}

function autorolePanelEmbed(state) {
  const roleText = state.roleId ? `<@&${state.roleId}>` : "No seleccionado";
  const targets = { new_members: "miembros humanos nuevos", new_bots: "bots nuevos", all_members: "todos los miembros actuales y futuros (excepto bots)" };
  return new EmbedBuilder().setColor(0x5865f2).setTitle("Panel de Autorole")
    .setDescription(`**Rol:** ${roleText}\n**Aplicar a:** ${targets[state.target] || "No seleccionado"}\n**Estado:** ${state.enabled ? "🟢 Encendido" : "🔴 Apagado"}`)
    .setFooter({ text: "El bot debe tener Gestionar roles y su rol más alto por encima del rol elegido." });
}

async function applyRoleToMember(member, config) {
  if (!member || member.user.bot || config.target === "new_bots") return false;
  const role = member.guild.roles.cache.get(config.roleId) || await member.guild.roles.fetch(config.roleId).catch(() => null);
  if (!role || member.roles.cache.has(role.id)) return false;
  const botMember = member.guild.members.me;
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles) || !role.editable) return false;
  await member.roles.add(role, "Autorole activado");
  return true;
}

async function handleAutoroleInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === "autorole") {
    if (!interaction.inGuild()) return interaction.reply({ content: "Este comando solo funciona en un servidor.", ephemeral: true });
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
      return interaction.reply({ content: "Necesitas el permiso Gestionar roles para configurar Autorole.", ephemeral: true });
    }
    const state = { roleId: null, target: null, enabled: false };
    await interaction.reply({ embeds: [autorolePanelEmbed(state)], components: autorolePanelRows(state), ephemeral: true });
    const panel = await interaction.fetchReply();
    const collector = panel.createMessageComponentCollector({ time: 600_000 });
    collector.on("collect", async (click) => {
      if (click.user.id !== interaction.user.id) return click.reply({ content: "Este panel solo lo puede usar quien lo abrió.", ephemeral: true });
      try {
        if (click.customId === "autorole:role") state.roleId = click.values[0];
        if (click.customId === "autorole:target") state.target = click.values[0];
        if (click.customId === "autorole:toggle") {
          if (state.enabled) {
            delete autoroleConfigs[interaction.guildId];
            persistAutoroleConfigs();
            state.enabled = false;
          } else {
            const role = await interaction.guild.roles.fetch(state.roleId).catch(() => null);
            const botMember = await interaction.guild.members.fetchMe();
            if (!role || role.id === interaction.guild.id || role.managed) {
              return click.reply({ content: "Elige un rol válido que no sea @everyone ni esté administrado por una integración.", ephemeral: true });
            }
            if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles) || !role.editable) {
              return click.reply({ content: "No puedo asignar ese rol. Comprueba Gestionar roles y que mi rol esté por encima del rol elegido.", ephemeral: true });
            }
            const config = { roleId: role.id, target: state.target, enabled: true };
            autoroleConfigs[interaction.guildId] = config;
            persistAutoroleConfigs();
            state.enabled = true;
            if (state.target === "all_members") {
              await click.deferUpdate();
              const members = await interaction.guild.members.fetch();
              let assigned = 0;
              for (const member of members.values()) {
                try { if (await applyRoleToMember(member, config)) assigned++; }
                catch (error) { console.error(`Autorole no pudo asignar a ${member.id}:`, error.message); }
              }
              return panel.edit({ embeds: [autorolePanelEmbed(state).setFooter({ text: `Activo. Se asignó el rol a ${assigned} miembro(s) existentes. Los nuevos miembros humanos también lo recibirán.` })], components: autorolePanelRows(state) });
            }
          }
        }
        return click.update({ embeds: [autorolePanelEmbed(state)], components: autorolePanelRows(state) });
      } catch (error) {
        console.error("Panel autorole:", error);
        if (!click.replied && !click.deferred) await click.reply({ content: `No se pudo actualizar el panel: ${error.message}`, ephemeral: true }).catch(() => {});
      }
    });
    collector.on("end", () => panel.edit({ components: [] }).catch(() => {}));
    return;
  }

  if (interaction.isChatInputCommand() && interaction.commandName === "afk") {
    const reason = interaction.options.getString("motivo")?.trim() || "Sin motivo";
    afkUsers.set(`${interaction.guildId}:${interaction.user.id}`, { since: Date.now(), reason });
    return interaction.reply({ embeds: [new EmbedBuilder().setColor(0x5865f2)
      .setDescription(`${interaction.user} está AFK\n**${reason}**\n${prettyDuration(0)}`)] });
  }
}

async function handleMessage(message) {
  if (!message.guild || message.author.bot) return;
  const key = `${message.guild.id}:${message.author.id}`;
  const isAfkCommand = new RegExp(`^${escapeRegExp(process.env.BOT_PREFIX || "!")}afk(?:\\s|$)`, "i").test(message.content.trim());

  for (const mentioned of message.mentions.users.values()) {
    const status = afkUsers.get(`${message.guild.id}:${mentioned.id}`);
    if (status && mentioned.id !== message.author.id) {
      await message.reply({ embeds: [new EmbedBuilder().setColor(0x5865f2)
        .setDescription(`${mentioned} está inactivo ${prettyDuration(Date.now() - status.since)}.`)] }).catch(() => {});
    }
  }

  if (afkUsers.has(key) && !isAfkCommand) {
    afkUsers.delete(key);
    await message.reply({ content: `Bienvenido de vuelta, ${message.author}. Ya no estás AFK.` }).catch(() => {});
  }

  const prefix = process.env.BOT_PREFIX || "!";
  const trimmed = message.content.trim();
  if (!trimmed.toLowerCase().startsWith(prefix.toLowerCase())) return;
  const [command, ...args] = trimmed.slice(prefix.length).split(/\s+/);
  const normalized = command?.toLowerCase();

  if (normalized === "afk") {
    const reason = args.join(" ").trim() || "Sin motivo";
    afkUsers.set(key, { since: Date.now(), reason });
    return message.reply({ embeds: [new EmbedBuilder().setColor(0x5865f2)
      .setDescription(`${message.author} está AFK\n**${reason}**\n${prettyDuration(0)}`)] });
  }
  if (normalized === "server" || normalized === "serverinfo") {
    return sendServerInfo(message, message.guild).catch((error) => {
      console.error("!server error:", error);
      message.reply("No pude obtener la información del servidor.").catch(() => {});
    });
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function schedulePurgeReplyDelete(message) {
  setTimeout(() => message.delete().catch(() => {}), 8_000).unref?.();
}

// Register the slash commands without replacing the existing command list.
if (REST?.prototype?.put) {
  const originalPut = REST.prototype.put;
  REST.prototype.put = function patchedPut(route, options = {}) {
    if (typeof route === "string" && /\/applications\/[^/]+\/guilds\/[^/]+\/commands$/.test(route)) {
      const body = Array.isArray(options.body) ? [...options.body] : [];
      const existing = new Set(body.map((command) => command.name));
      if (!existing.has("autorole")) body.push({
        name: "autorole", description: "Configura los roles automáticos del servidor",
        default_member_permissions: String(PermissionFlagsBits.ManageRoles)
      });
      if (!existing.has("afk")) body.push({
        name: "afk", description: "Indica que estás ausente", options: [{
          name: "motivo", description: "Motivo de tu ausencia", type: ApplicationCommandOptionType.String,
          required: false, max_length: 200
        }]
      });
      options = { ...options, body };
    }
    return originalPut.call(this, route, options);
  };
}

// Wire feature handlers to the bot's existing discord.js Client, and make purge
// confirmations self-delete after eight seconds (prefix and ephemeral slash reply).
const originalClientOn = discord.Client.prototype.on;
discord.Client.prototype.on = function patchedClientOn(event, listener) {
  const result = originalClientOn.call(this, event, listener);
  if (!this.__luckEnhancementsWired && event === "interactionCreate") {
    this.__luckEnhancementsWired = true;
    originalClientOn.call(this, "interactionCreate", (interaction) => {
      handleAutoroleInteraction(interaction).catch((error) => console.error("Comando extra:", error));
      if (interaction.isChatInputCommand?.() && interaction.commandName === "purge") {
        const originalEditReply = interaction.editReply.bind(interaction);
        interaction.editReply = async (...args) => {
          const response = await originalEditReply(...args);
          setTimeout(() => interaction.deleteReply().catch(() => {}), 8_000).unref?.();
          return response;
        };
      }
    });
    originalClientOn.call(this, "guildMemberAdd", async (member) => {
      const config = autoroleConfigs[member.guild.id];
      if (!config?.enabled) return;
      const shouldAssign = (config.target === "new_members" && !member.user.bot)
        || (config.target === "new_bots" && member.user.bot)
        || (config.target === "all_members" && !member.user.bot);
      if (!shouldAssign) return;
      try { await applyRoleToMember(member, config); }
      catch (error) { console.error(`No se pudo asignar autorole a ${member.id}:`, error); }
    });
  }
  if (event === "messageCreate" && !this.__luckMessageEnhancementWired) {
    this.__luckMessageEnhancementWired = true;
    originalClientOn.call(this, "messageCreate", (message) => {
      handleMessage(message).catch((error) => console.error("Comando AFK/server:", error));
    });
  }
  return result;
};

// Prefix purge confirmations are sent through channel.send; only messages with
// the existing purge success title are scheduled for deletion.
for (const prototype of [discord.TextChannel?.prototype, discord.ThreadChannel?.prototype].filter(Boolean)) {
  const originalSend = prototype.send;
  if (!originalSend || prototype.__luckPurgeWrapped) continue;
  prototype.__luckPurgeWrapped = true;
  prototype.send = async function patchedSend(options) {
    const sent = await originalSend.call(this, options);
    const embeds = options?.embeds || [];
    const isPurgeNotice = embeds.some((embed) => (embed?.title || embed?.data?.title) === "Limpieza completada");
    if (isPurgeNotice) schedulePurgeReplyDelete(sent);
    return sent;
  };
}
