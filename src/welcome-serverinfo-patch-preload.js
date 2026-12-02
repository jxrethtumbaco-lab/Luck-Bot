// Fix serverinfo pagination buttons and provide an interactive welcome-message panel.
require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const discord = require("discord.js");
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  GatewayIntentBits, PermissionFlagsBits, RoleSelectMenuBuilder,
  ChannelSelectMenuBuilder, StringSelectMenuBuilder, ModalBuilder,
  TextInputBuilder, TextInputStyle, REST, ApplicationCommandOptionType
} = discord;

const CONFIG_FILE = path.join(process.cwd(), "welcome-config.json");
let welcomeConfigs = {};
try { welcomeConfigs = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); }
catch (error) { if (error.code !== "ENOENT") console.error("No se pudo leer welcome-config.json:", error); }
function saveWelcomeConfigs() {
  fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(welcomeConfigs, null, 2)}\n`);
}

function serverListing(guild, kind, page) {
  const perPage = 15;
  const entries = kind === "roles"
    ? [...guild.roles.cache.values()].filter((role) => role.id !== guild.id).sort((a, b) => b.position - a.position)
    : [...guild.emojis.cache.values()].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const pages = Math.max(1, Math.ceil(entries.length / perPage));
  const current = Math.max(0, Math.min(page, pages - 1));
  const offset = current * perPage;
  const lines = entries.slice(offset, offset + perPage).map((entry, index) => kind === "roles"
    ? `**${offset + index + 1}.** <@&${entry.id}> — posición ${entry.position}`
    : `**${offset + index + 1}.** ${entry} — :${entry.name || "emoji"}:`);
  const embed = new EmbedBuilder().setColor(0x5865f2)
    .setTitle(`${kind === "roles" ? "Roles" : "Emojis"} de ${guild.name}`)
    .setDescription(lines.join("\n") || `No hay ${kind}.`)
    .setFooter({ text: `${entries.length} ${kind} • Página ${current + 1}/${pages}` });
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`serverinfo:${kind}:prev`).setLabel("‹").setStyle(ButtonStyle.Secondary).setDisabled(current === 0),
    new ButtonBuilder().setCustomId(`serverinfo:${kind}:next`).setLabel("›").setStyle(ButtonStyle.Secondary).setDisabled(current >= pages - 1)
  )];
  return { embed, components, page: current };
}

function handleServerInfoButton(interaction) {
  if (!interaction.isButton() || !/^serverinfo:(roles|emojis):(prev|next)$/.test(interaction.customId)) return false;
  const [, kind, direction] = interaction.customId.split(":");
  const footer = interaction.message.embeds?.[0]?.footer?.text || "";
  const currentPage = Number(footer.match(/P(?:á|a)gina\s+(\d+)/i)?.[1] || 1) - 1;
  const page = currentPage + (direction === "next" ? 1 : -1);
  const result = serverListing(interaction.guild, kind, page);
  interaction.update({ embeds: [result.embed], components: result.components }).catch((error) => {
    console.error("No se pudo cambiar la página de serverinfo:", error);
    if (!interaction.replied && !interaction.deferred) interaction.reply({ content: "No se pudo mostrar esa página.", ephemeral: true }).catch(() => {});
  });
  return true;
}

function panelEmbed(state) {
  const imageLabel = state.imageMode === "server" ? "Icono del servidor"
    : state.imageMode === "none" ? "Sin imagen"
      : state.imageUrl ? "Imagen personalizada" : "Adjunta una imagen o configura una URL";
  return new EmbedBuilder().setColor(validColor(state.color) ? parseInt(state.color.slice(1), 16) : 0x5865f2)
    .setTitle("Configuración de bienvenida")
    .setDescription(`**Canal:** ${state.channelId ? `<#${state.channelId}>` : "No seleccionado"}\n**Título:** ${state.title || "¡Bienvenido!"}\n**Texto:** ${state.message || "¡Hola {user}, bienvenido/a a {server}!"}\n**Imagen:** ${imageLabel}\n**Color:** ${state.color || "#5865F2"}\n**Rol opcional:** ${state.roleId ? `<@&${state.roleId}>` : "Ninguno"}\n\nVariables disponibles: \`{user}\`, \`{server}\`, \`{memberCount}\`.`)
    .setFooter({ text: "Guarda la configuración para activarla. Usa vista previa para probarla aquí." });
}
function validColor(color) { return /^#[0-9a-f]{6}$/i.test(color || ""); }
function panelRows(state, currentChannelId) {
  const channelRow = new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
    .setCustomId("welcome:channel").setPlaceholder("Selecciona el canal de bienvenida")
    .setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1));
  const imageRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId("welcome:image").setPlaceholder("Elige la imagen")
    .addOptions(
      { label: "Usar imagen subida o URL", value: "custom" },
      { label: "Usar icono del servidor", value: "server" },
      { label: "Sin imagen", value: "none" }
    ));
  const roleRow = new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder()
    .setCustomId("welcome:role").setPlaceholder("Rol opcional para mencionar (o no selecciones)")
    .setMinValues(1).setMaxValues(1));
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("welcome:current").setLabel("Usar canal actual").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("welcome:edit").setLabel("Editar bienvenida").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("welcome:preview").setLabel("Vista previa").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("welcome:save").setLabel("Guardar y activar").setStyle(ButtonStyle.Success)
  );
  return [channelRow, imageRow, roleRow, buttons];
}
function renderWelcome(state, member) {
  const userMention = `<@${member.id}>`;
  const title = (state.title || "¡Bienvenido!").replaceAll("{user}", member.user.username).replaceAll("{server}", member.guild.name).replaceAll("{memberCount}", String(member.guild.memberCount));
  const description = (state.message || "¡Hola {user}, bienvenido/a a {server}!\nAhora somos {memberCount} miembros.")
    .replaceAll("{user}", userMention).replaceAll("{server}", member.guild.name).replaceAll("{memberCount}", String(member.guild.memberCount));
  const embed = new EmbedBuilder().setColor(validColor(state.color) ? parseInt(state.color.slice(1), 16) : 0x5865f2)
    .setTitle(title.slice(0, 256)).setDescription(description.slice(0, 4000)).setTimestamp();
  if (state.imageMode === "server") {
    const icon = member.guild.iconURL({ size: 1024 });
    if (icon) embed.setImage(icon);
  } else if (state.imageMode === "custom" && state.imageUrl) embed.setImage(state.imageUrl);
  if (state.roleId) embed.addFields({ name: "Rol", value: `<@&${state.roleId}>` });
  return embed;
}
async function openEditModal(interaction, state) {
  const modal = new ModalBuilder().setCustomId("welcome:edit-modal").setTitle("Editar mensaje de bienvenida");
  const title = new TextInputBuilder().setCustomId("title").setLabel("Título ({user}, {server}, {memberCount})")
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256).setValue(state.title || "¡Bienvenido!");
  const text = new TextInputBuilder().setCustomId("message").setLabel("Mensaje (variables: {user}, {server}, {memberCount})")
    .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
    .setValue(state.message || "¡Hola {user}, bienvenido/a a {server}! Ahora somos {memberCount} miembros.");
  const color = new TextInputBuilder().setCustomId("color").setLabel("Color hexadecimal del fondo, ej. #5865F2")
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7).setValue(state.color || "#5865F2");
  const image = new TextInputBuilder().setCustomId("image").setLabel("URL de imagen opcional (o usa una imagen adjunta)")
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500).setValue(state.imageUrl || "");
  modal.addComponents(...[title, text, color, image].map((input) => new ActionRowBuilder().addComponents(input)));
  await interaction.showModal(modal);
}
async function handleWelcomeCommand(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === "bienvenida") {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "Necesitas Gestionar servidor para configurar la bienvenida.", ephemeral: true });
    }
    const previous = welcomeConfigs[interaction.guildId] || {};
    const attachment = interaction.options.getAttachment("imagen");
    const state = {
      channelId: previous.channelId || null,
      title: previous.title || "¡Bienvenido!",
      message: previous.message || "¡Hola {user}, bienvenido/a a {server}! Ahora somos {memberCount} miembros.",
      color: previous.color || "#5865F2",
      imageUrl: attachment?.url || previous.imageUrl || "",
      imageMode: attachment ? "custom" : (previous.imageMode || "server"),
      roleId: previous.roleId || null
    };
    await interaction.reply({ embeds: [panelEmbed(state)], components: panelRows(state, interaction.channelId), ephemeral: true });
    const panel = await interaction.fetchReply();
    const collector = panel.createMessageComponentCollector({ time: 900_000 });
    collector.on("collect", async (click) => {
      if (click.user.id !== interaction.user.id) return click.reply({ content: "Este panel solo lo puede usar quien lo abrió.", ephemeral: true });
      try {
        if (click.customId === "welcome:channel") state.channelId = click.values[0];
        if (click.customId === "welcome:image") state.imageMode = click.values[0];
        if (click.customId === "welcome:role") state.roleId = click.values[0];
        if (click.customId === "welcome:current") state.channelId = interaction.channelId;
        if (click.customId === "welcome:edit") return openEditModal(click, state);
        if (click.customId === "welcome:preview") {
          await click.reply({ embeds: [renderWelcome(state, interaction.member)], ephemeral: true, allowedMentions: { parse: [] } });
          return;
        }
        if (click.customId === "welcome:save") {
          if (!state.channelId) return click.reply({ content: "Selecciona un canal o pulsa «Usar canal actual» antes de guardar.", ephemeral: true });
          if (!validColor(state.color)) return click.reply({ content: "El color debe estar en formato hexadecimal, por ejemplo #5865F2.", ephemeral: true });
          welcomeConfigs[interaction.guildId] = { ...state };
          saveWelcomeConfigs();
          await click.update({ embeds: [panelEmbed(state).setFooter({ text: "¡Bienvenida guardada y activada para los nuevos miembros!" })], components: panelRows(state, interaction.channelId) });
          return;
        }
        await click.update({ embeds: [panelEmbed(state)], components: panelRows(state, interaction.channelId) });
      } catch (error) {
        console.error("Panel de bienvenida:", error);
        if (!click.replied && !click.deferred) await click.reply({ content: `No se pudo actualizar: ${error.message}`, ephemeral: true }).catch(() => {});
      }
    });
    collector.on("end", () => panel.edit({ components: [] }).catch(() => {}));
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId === "welcome:edit-modal") {
    const state = welcomePanels.get(`${interaction.guildId}:${interaction.user.id}`);
    if (!state) return interaction.reply({ content: "El panel expiró. Ejecuta /bienvenida de nuevo.", ephemeral: true });
    const title = interaction.fields.getTextInputValue("title").trim();
    const message = interaction.fields.getTextInputValue("message").trim();
    const color = interaction.fields.getTextInputValue("color").trim();
    const imageUrl = interaction.fields.getTextInputValue("image").trim();
    if (color && !validColor(color)) return interaction.reply({ content: "Color inválido; usa formato #RRGGBB, por ejemplo #5865F2.", ephemeral: true });
    if (imageUrl && !/^https?:\/\//i.test(imageUrl)) return interaction.reply({ content: "La URL de imagen debe comenzar con http:// o https://.", ephemeral: true });
    state.title = title || "¡Bienvenido!";
    state.message = message || "¡Hola {user}, bienvenido/a a {server}! Ahora somos {memberCount} miembros.";
    state.color = color || "#5865F2";
    if (imageUrl) { state.imageUrl = imageUrl; state.imageMode = "custom"; }
    return interaction.reply({ content: "Texto y estilo actualizados. Vuelve al panel para guardar o previsualizar.", ephemeral: true });
  }
}
const welcomePanels = new Map();

// Register /bienvenida while preserving all commands already registered by the bot.
if (REST?.prototype?.put) {
  const originalPut = REST.prototype.put;
  REST.prototype.put = function putWithWelcome(route, options = {}) {
    if (typeof route === "string" && /\/applications\/[^/]+\/guilds\/[^/]+\/commands$/.test(route)) {
      const body = Array.isArray(options.body) ? [...options.body] : [];
      if (!body.some((command) => command.name === "bienvenida")) body.push({
        name: "bienvenida", description: "Configura y activa mensajes de bienvenida",
        default_member_permissions: String(PermissionFlagsBits.ManageGuild),
        options: [{ name: "imagen", description: "Sube una imagen para la bienvenida (opcional)", type: ApplicationCommandOptionType.Attachment, required: false }]
      });
      options = { ...options, body };
    }
    return originalPut.call(this, route, options);
  };
}

// Add the privileged Guild Members intent, required for welcome events. It must
// also be enabled in the Discord Developer Portal for the bot application.
const originalLogin = discord.Client.prototype.login;
discord.Client.prototype.login = function loginWithMemberIntent(...args) {
  this.options.intents.add(GatewayIntentBits.GuildMembers);
  return originalLogin.apply(this, args);
};

const originalOn = discord.Client.prototype.on;
discord.Client.prototype.on = function onWithWelcomeAndServerinfo(event, listener) {
  const result = originalOn.call(this, event, listener);
  if (event === "interactionCreate" && !this.__welcomeServerInfoListener) {
    this.__welcomeServerInfoListener = true;
    originalOn.call(this, "interactionCreate", (interaction) => {
      if (handleServerInfoButton(interaction)) return;
      if (interaction.isChatInputCommand?.() && interaction.commandName === "bienvenida") {
        const initial = welcomeConfigs[interaction.guildId] || {};
        const attachment = interaction.options.getAttachment("imagen");
        const state = {
          channelId: initial.channelId || null,
          title: initial.title || "¡Bienvenido!",
          message: initial.message || "¡Hola {user}, bienvenido/a a {server}! Ahora somos {memberCount} miembros.",
          color: initial.color || "#5865F2",
          imageUrl: attachment?.url || initial.imageUrl || "",
          imageMode: attachment ? "custom" : (initial.imageMode || "server"),
          roleId: initial.roleId || null
        };
        welcomePanels.set(`${interaction.guildId}:${interaction.user.id}`, state);
      }
      handleWelcomeCommand(interaction).catch((error) => console.error("Bienvenida:", error));
    });
  }
  if (event === "guildMemberAdd" && !this.__welcomeMemberListener) {
    this.__welcomeMemberListener = true;
    originalOn.call(this, "guildMemberAdd", async (member) => {
      const config = welcomeConfigs[member.guild.id];
      if (!config?.channelId) return;
      const channel = member.guild.channels.cache.get(config.channelId)
        || await member.guild.channels.fetch(config.channelId).catch(() => null);
      if (!channel?.isTextBased?.()) return;
      try {
        await channel.send({ embeds: [renderWelcome(config, member)], allowedMentions: {
          users: [member.id], roles: config.roleId ? [config.roleId] : [], parse: []
        } });
      } catch (error) { console.error(`No se pudo enviar bienvenida a ${member.id}:`, error); }
    });
  }
  return result;
};
