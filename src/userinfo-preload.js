// /userinfo and !info command support, with public/private slash visibility and
// persistent message counts. Existing command handlers are left untouched.
const fs = require("node:fs");
const path = require("node:path");
const discord = require("discord.js");
const {
  ActionRowBuilder, ApplicationCommandOptionType, EmbedBuilder,
  PermissionFlagsBits, REST
} = discord;

const COUNTS_PATH = path.join(process.cwd(), "userinfo-message-counts.json");
let messageCounts = {};
try { messageCounts = JSON.parse(fs.readFileSync(COUNTS_PATH, "utf8")); }
catch (error) { if (error.code !== "ENOENT") console.error("userinfo counts file:", error); }
function saveCounts() {
  try { fs.writeFileSync(COUNTS_PATH, `${JSON.stringify(messageCounts)}\n`); }
  catch (error) { console.error("No se pudo guardar el conteo de mensajes:", error); }
}
function escapeMarkdown(value) {
  return String(value ?? "—").replace(/[\\`*_{}\[\]()#+\-.!|>]/g, "\\$&").slice(0, 900);
}
function formatRoles(member) {
  const roles = member.roles.cache.filter((role) => role.id !== member.guild.id)
    .sort((a, b) => b.position - a.position);
  if (!roles.size) return "Ninguno";
  const listed = [...roles.values()].slice(0, 20).map((role) => `<@&${role.id}>`);
  return `${roles.size} rol(es): ${listed.join(", ")}${roles.size > listed.length ? ` y ${roles.size - listed.length} más` : ""}`;
}
function permissionSummary(member) {
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return "Administrador (todos)";
  const labels = [
    [PermissionFlagsBits.ManageGuild, "Gestionar servidor"],
    [PermissionFlagsBits.ManageChannels, "Gestionar canales"],
    [PermissionFlagsBits.ManageRoles, "Gestionar roles"],
    [PermissionFlagsBits.BanMembers, "Banear miembros"],
    [PermissionFlagsBits.KickMembers, "Expulsar miembros"],
    [PermissionFlagsBits.ModerateMembers, "Moderar miembros"],
    [PermissionFlagsBits.ManageMessages, "Gestionar mensajes"]
  ];
  const granted = labels.filter(([flag]) => member.permissions.has(flag)).map(([, label]) => label);
  return granted.length ? granted.join(", ") : "Permisos básicos del servidor";
}
function riskSummary(member, user) {
  const reasons = [];
  if (member.id === member.guild.ownerId) reasons.push("Es el dueño del servidor.");
  if (user.bot) reasons.push("La cuenta es un bot.");
  if (member.permissions.has(PermissionFlagsBits.Administrator)) reasons.push("Tiene permisos de administrador.");
  return { level: reasons.length >= 2 ? "Medio" : "Bajo", detail: reasons.length ? reasons.join(" ") : "Nada llamativo." };
}
async function makeUserInfo(guild, user) {
  const member = await guild.members.fetch({ user: user.id, force: true }).catch(() => null);
  if (!member) throw new Error("Ese usuario no pertenece a este servidor.");
  const created = Math.floor(user.createdTimestamp / 1000);
  const joined = member.joinedTimestamp ? Math.floor(member.joinedTimestamp / 1000) : null;
  const owner = member.id === guild.ownerId;
  const risk = riskSummary(member, user);
  const count = Number(messageCounts[guild.id]?.[user.id] || 0);
  const ticketChannels = guild.channels.cache.filter((channel) =>
    channel.isTextBased?.() && /^(ticket|ticket-|ticket_)/i.test(channel.name || "")
  ).size;
  const embed = new EmbedBuilder().setColor(user.bot ? 0x7d8590 : 0x5865f2)
    .setTitle(guild.name.slice(0, 256))
    .setDescription(`## ${user}\n**Cuenta**\n> **ID:** \`${user.id}\`\n> **Cuenta creada:** <t:${created}:F> (<t:${created}:R>)\n> **Tipo:** ${user.bot ? "Bot" : "Persona"}\n> **Insignias de Discord:** Ninguna pública\n\n-# Discord no expone a los bots las insignias privadas de Nitro, Booster, misiones u Orbs. La decoración y placa tampoco permiten confirmar Nitro.`)
    .addFields(
      { name: "En este servidor", value: `> **Estado:** ${owner ? "Dueño del servidor" : "Miembro"}\n> **Apodo:** ${escapeMarkdown(member.nickname || user.username)}\n> **Entró:** ${joined ? `<t:${joined}:F> (<t:${joined}:R>)` : "No disponible"}\n> **Roles (${member.roles.cache.filter((role) => role.id !== guild.id).size}):** ${formatRoles(member)}\n> **Permisos:** ${permissionSummary(member)}`, inline: false },
      { name: "LUCK", value: `> **Tickets abiertos:** ${ticketChannels}\n> **Tickets totales:** No disponible\n> **Mensajes contados:** ${count.toLocaleString("es-ES")}`, inline: false },
      { name: `Riesgo: ${risk.level}`, value: `> ${risk.detail}\n\n-# LUCK • Ficha de seguridad. Los datos de moderación no se exponen en este comando.`, inline: false }
    ).setThumbnail(user.displayAvatarURL({ size: 256 })).setTimestamp();
  return embed;
}
async function resolvePrefixUser(message, args) {
  const mentioned = message.mentions.users.first();
  if (mentioned) return mentioned;
  const id = args.find((item) => /^\d{17,20}$/.test(item));
  if (id) return message.client.users.fetch(id).catch(() => null);
  return message.author;
}
async function handleUserInfo(interaction) {
  if (!interaction.isChatInputCommand?.() || interaction.commandName !== "userinfo") return;
  if (!interaction.inGuild()) return interaction.reply({ content: "Este comando solo funciona dentro de un servidor.", ephemeral: true });
  await interaction.deferReply({ ephemeral: interaction.options.getString("visibilidad") !== "canal" });
  try {
    const user = interaction.options.getUser("usuario") || interaction.user;
    const embed = await makeUserInfo(interaction.guild, user);
    await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    await interaction.editReply({ content: error.message || "No se pudo obtener la información del usuario.", embeds: [] });
  }
}

// Register the slash command alongside the existing deployment list.
if (REST?.prototype?.put && !REST.prototype.__userinfoCommandRegistered) {
  const originalPut = REST.prototype.put;
  REST.prototype.put = function putWithUserInfo(route, options = {}) {
    if (typeof route === "string" && /\/applications\/[^/]+\/guilds\/[^/]+\/commands$/.test(route)) {
      const body = Array.isArray(options.body) ? [...options.body] : [];
      if (!body.some((command) => command.name === "userinfo")) body.push({
        name: "userinfo",
        description: "Muestra la ficha de una persona del servidor",
        options: [
          { name: "usuario", description: "Usuario (si se omite, te muestra a ti)", type: ApplicationCommandOptionType.User, required: false },
          { name: "visibilidad", description: "Quién puede ver la ficha", type: ApplicationCommandOptionType.String, required: false,
            choices: [{ name: "Solo yo", value: "privado" }, { name: "En el canal", value: "canal" }] }
        ]
      });
      options = { ...options, body };
    }
    return originalPut.call(this, route, options);
  };
  REST.prototype.__userinfoCommandRegistered = true;
}

const originalOn = discord.Client.prototype.on;
discord.Client.prototype.on = function onWithUserInfo(event, listener) {
  const result = originalOn.call(this, event, listener);
  if (event === "interactionCreate" && !this.__userinfoInteractionHandler) {
    this.__userinfoInteractionHandler = true;
    originalOn.call(this, "interactionCreate", (interaction) => {
      handleUserInfo(interaction).catch((error) => {
        console.error("/userinfo:", error);
        if (!interaction.replied && !interaction.deferred) interaction.reply({ content: "No se pudo mostrar la ficha.", ephemeral: true }).catch(() => {});
      });
    });
  }
  if (event === "messageCreate" && !this.__userinfoMessageCounter) {
    this.__userinfoMessageCounter = true;
    originalOn.call(this, "messageCreate", (message) => {
      if (!message.guild || message.author.bot) return;
      const map = messageCounts[message.guild.id] ||= {};
      map[message.author.id] = (Number(map[message.author.id]) || 0) + 1;
      saveCounts();
      const prefix = process.env.BOT_PREFIX || "!";
      const [raw, ...args] = message.content.trim().split(/\s+/);
      if (!raw?.toLowerCase().startsWith(prefix) || raw.slice(prefix.length).toLowerCase() !== "info") return;
      resolvePrefixUser(message, args).then(async (user) => {
        if (!user) return message.reply("No encontré ese usuario.");
        const embed = await makeUserInfo(message.guild, user);
        return message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      }).catch((error) => {
        console.error("!info:", error);
        message.reply(error.message || "No se pudo mostrar la ficha.").catch(() => {});
      });
    });
  }
  return result;
};
