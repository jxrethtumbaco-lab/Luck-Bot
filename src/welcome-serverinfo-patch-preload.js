// Interactive server welcome configuration, public server-info pagination, and optional welcome DMs.
require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const discord = require("discord.js");
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  GatewayIntentBits, PermissionFlagsBits, RoleSelectMenuBuilder, ChannelSelectMenuBuilder,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle
} = discord;

const CONFIG_FILE = path.join(process.cwd(), "welcome-config.json");
const welcomePanels = new Map();
let welcomeConfigs = {};
try { welcomeConfigs = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); }
catch (error) { if (error.code !== "ENOENT") console.error("No se pudo leer welcome-config.json:", error); }
function saveWelcomeConfigs() { fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(welcomeConfigs, null, 2)}\n`); }
function validColor(color) { return /^#[0-9a-f]{6}$/i.test(color || ""); }
function getColorValue(color) { return parseInt((validColor(color) ? color : "#5865F2").slice(1), 16); }
function panelStateKey(interaction) { return `${interaction.guildId}:${interaction.user.id}`; }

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
  return {
    embed: new EmbedBuilder().setColor(0x5865f2).setTitle(`${kind === "roles" ? "Roles" : "Emojis"} de ${guild.name}`)
      .setDescription(lines.join("\n") || `No hay ${kind}.`).setFooter({ text: `${entries.length} ${kind} • Página ${current + 1}/${pages}` }),
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`serverinfo:${kind}:prev`).setLabel("‹").setStyle(ButtonStyle.Secondary).setDisabled(current === 0),
      new ButtonBuilder().setCustomId(`serverinfo:${kind}:next`).setLabel("›").setStyle(ButtonStyle.Secondary).setDisabled(current >= pages - 1)
    )]
  };
}
async function handleServerInfoButton(interaction) {
  if (!interaction.isButton() || !/^serverinfo:(roles|emojis):(prev|next)$/.test(interaction.customId)) return false;
  const [, kind, direction] = interaction.customId.split(":");
  const footer = interaction.message.embeds?.[0]?.footer?.text || "";
  const current = Number(footer.match(/P(?:á|a)gina\s+(\d+)/i)?.[1] || 1) - 1;
  const result = serverListing(interaction.guild, kind, current + (direction === "next" ? 1 : -1));
  await interaction.update({ embeds: [result.embed], components: result.components });
  return true;
}

function panelEmbed(state) {
  const imageLabel = state.imageMode === "server" ? "Icono del servidor"
    : state.imageMode === "none" ? "Sin imagen"
      : state.imageUrl ? "Imagen personalizada" : "Selecciona una imagen al ejecutar /bienvenida o configura su URL al editar";
  return new EmbedBuilder().setColor(getColorValue(state.color)).setTitle("Configuración de bienvenida")
    .setDescription(`**Canal:** ${state.channelId ? `<#${state.channelId}>` : "No seleccionado"}\n**Título:** ${state.title}\n**Texto:** ${state.message}\n**Imagen:** ${imageLabel}\n**Color del fondo:** ${state.color}\n**Rol opcional:** ${state.roleId ? `<@&${state.roleId}>` : "Ninguno"}\n**Bienvenida por DM:** ${state.dmWelcome ? "Activada" : "Desactivada"}\n\nVariables: \`{user}\`, \`{server}\`, \`{memberCount}\`.`)
    .setFooter({ text: "Selecciona el canal, personaliza el mensaje y guarda para activar la bienvenida." });
}
function panelRows(state) {
  const channelRow = new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId("welcome:channel")
    .setPlaceholder("Selecciona canal de bienvenida").setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1));
  const imageRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("welcome:image").setPlaceholder("Elige imagen o fondo")
    .addOptions({ label: "Imagen subida o URL", value: "custom" }, { label: "Icono del servidor", value: "server" }, { label: "Sin imagen", value: "none" }));
  const colorRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("welcome:color").setPlaceholder("Selecciona un color")
    .addOptions(
      { label: "Azul Discord", value: "#5865F2" }, { label: "Rojo", value: "#FF0000" }, { label: "Verde", value: "#00FF00" },
      { label: "Morado", value: "#8000FF" }, { label: "Rosa", value: "#FF69B4" }, { label: "Naranja", value: "#FF8C00" },
      { label: "Negro", value: "#000000" }, { label: "Blanco", value: "#FFFFFF" }, { label: "Escribir otro color…", value: "custom" }
    ));
  const roleRow = new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId("welcome:role")
    .setPlaceholder("Elige un rol opcional para mencionar").setMinValues(1).setMaxValues(1));
  const settings = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("welcome:current").setLabel("Usar canal actual").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("welcome:edit").setLabel("Editar texto / URL / color").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("welcome:preview").setLabel("Vista previa").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("welcome:save").setLabel("Guardar configuración").setStyle(ButtonStyle.Success)
  );
  const dm = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("welcome:dm-toggle")
    .setLabel(state.dmWelcome ? "Desactivar bienvenida por DM" : "Activar bienvenida por DM")
    .setStyle(state.dmWelcome ? ButtonStyle.Danger : ButtonStyle.Success));
  return [channelRow, imageRow, colorRow, roleRow, settings, dm];
}
function renderWelcome(state, member) {
  const mention = `<@${member.id}>`;
  const title = (state.title || "¡Bienvenido!").replaceAll("{user}", member.user.username).replaceAll("{server}", member.guild.name).replaceAll("{memberCount}", String(member.guild.memberCount));
  const description = (state.message || "¡Hola {user}, bienvenido/a a {server}! Ahora somos {memberCount} miembros.")
    .replaceAll("{user}", mention).replaceAll("{server}", member.guild.name).replaceAll("{memberCount}", String(member.guild.memberCount));
  const embed = new EmbedBuilder().setColor(getColorValue(state.color)).setTitle(title.slice(0, 256)).setDescription(description.slice(0, 4000)).setTimestamp();
  if (state.imageMode === "server") { const icon = member.guild.iconURL({ size: 1024 }); if (icon) embed.setImage(icon); }
  else if (state.imageMode === "custom" && state.imageUrl) embed.setImage(state.imageUrl);
  if (state.roleId) embed.addFields({ name: "Rol", value: `<@&${state.roleId}>` });
  return embed;
}
function welcomeDmEmbed(member) {
  const guild = member.guild;
  const text = `### <a:emoji_11:1550844583083249664> ¡Bienvenido/a, <@${member.id}>!\nHola, **${member.user.username}**. ¡Qué bueno tenerte en **${guild.name}**! Ya somos **(${guild.memberCount})** miembros. Aquí podrás conocer gente, conversar y pasarla bien.\n\n**<:6375rules:1551834832974250024> Reglas del servidor**\nAntes de empezar, lee las reglas del servidor: así sabrás cómo convivir aquí y evitarás sanciones.\n\n**<:861752staff:1551818743271657512> Servidor protegido**\n**Vold** cuida este servidor las 24 horas contra raids y spam, para que puedas estar tranquilo/a.\n\n**<a:emoji_21:1550844590393925652> Soporte de Vold**\n-# Si tienes alguna pregunta, no dudes en preguntar a cualquier miembro del equipo de **${guild.name}**.`;
  return new EmbedBuilder().setColor(0x5865f2).setDescription(text).setThumbnail(guild.iconURL({ size: 256 }) || member.user.displayAvatarURL()).setTimestamp();
}
function openEditModal(interaction, state) {
  const modal = new ModalBuilder().setCustomId("welcome:edit-modal").setTitle("Editar mensaje de bienvenida");
  const fields = [
    new TextInputBuilder().setCustomId("title").setLabel("Título ({user}, {server}, {memberCount})").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100).setValue(state.title.slice(0, 100)),
    new TextInputBuilder().setCustomId("message").setLabel("Mensaje: {user}, {server}, {memberCount}").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setValue(state.message.slice(0, 1000)),
    new TextInputBuilder().setCustomId("color").setLabel("Color hexadecimal (#FF0000)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7).setValue(state.color.slice(0, 7)),
    new TextInputBuilder().setCustomId("image").setLabel("URL de imagen opcional").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500).setValue(state.imageUrl.slice(0, 500))
  ];
  modal.addComponents(...fields.map((field) => new ActionRowBuilder().addComponents(field)));
  return interaction.showModal(modal);
}
async function handleWelcomeCommand(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === "bienvenida") {
    if (!interaction.inGuild()) return interaction.reply({ content: "Este comando solo funciona dentro de un servidor.", ephemeral: true });
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return interaction.reply({ content: "Necesitas Gestionar servidor para configurar la bienvenida.", ephemeral: true });
    const previous = welcomeConfigs[interaction.guildId] || {};
    const attachment = interaction.options.getAttachment("imagen");
    const state = {
      channelId: previous.channelId || null, title: previous.title || "¡Bienvenido!",
      message: previous.message || "¡Hola {user}, bienvenido/a a {server}! Ahora somos {memberCount} miembros.",
      color: previous.color || "#5865F2", imageUrl: attachment?.url || previous.imageUrl || "",
      imageMode: attachment ? "custom" : (previous.imageMode || "server"), roleId: previous.roleId || null,
      dmWelcome: Boolean(previous.dmWelcome)
    };
    await interaction.reply({ embeds: [panelEmbed(state)], components: panelRows(state), ephemeral: true });
    const panel = await interaction.fetchReply();
    state.panelMessage = panel;
    welcomePanels.set(panelStateKey(interaction), state);
    const collector = panel.createMessageComponentCollector({ time: 900_000 });
    collector.on("collect", async (click) => {
      if (click.user.id !== interaction.user.id) return click.reply({ content: "Este panel solo lo puede usar quien lo abrió.", ephemeral: true });
      try {
        if (click.customId === "welcome:channel") state.channelId = click.values[0];
        else if (click.customId === "welcome:image") state.imageMode = click.values[0];
        else if (click.customId === "welcome:color") { if (click.values[0] === "custom") return openEditModal(click, state); state.color = click.values[0]; }
        else if (click.customId === "welcome:role") state.roleId = click.values[0];
        else if (click.customId === "welcome:current") state.channelId = interaction.channelId;
        else if (click.customId === "welcome:edit") return openEditModal(click, state);
        else if (click.customId === "welcome:preview") return click.reply({ embeds: [renderWelcome(state, interaction.member)], ephemeral: true, allowedMentions: { parse: [] } });
        else if (click.customId === "welcome:dm-toggle") {
          state.dmWelcome = !state.dmWelcome;
          welcomeConfigs[interaction.guildId] = { ...(welcomeConfigs[interaction.guildId] || {}), dmWelcome: state.dmWelcome };
          saveWelcomeConfigs();
        } else if (click.customId === "welcome:save") {
          if (!state.channelId) return click.reply({ content: "Selecciona un canal o usa el canal actual antes de guardar.", ephemeral: true });
          if (!validColor(state.color)) return click.reply({ content: "El color debe tener formato #RRGGBB, por ejemplo #FF0000.", ephemeral: true });
          welcomeConfigs[interaction.guildId] = { channelId: state.channelId, title: state.title, message: state.message, color: state.color, imageUrl: state.imageUrl, imageMode: state.imageMode, roleId: state.roleId, dmWelcome: state.dmWelcome };
          saveWelcomeConfigs();
          return click.update({ embeds: [panelEmbed(state).setFooter({ text: "Configuración de bienvenida guardada." })], components: panelRows(state) });
        }
        return click.update({ embeds: [panelEmbed(state)], components: panelRows(state) });
      } catch (error) {
        console.error("Panel de bienvenida:", error);
        if (!click.replied && !click.deferred) await click.reply({ content: `No se pudo actualizar: ${error.message}`, ephemeral: true }).catch(() => {});
      }
    });
    collector.on("end", () => { welcomePanels.delete(panelStateKey(interaction)); panel.edit({ components: [] }).catch(() => {}); });
    return;
  }
  if (interaction.isModalSubmit() && interaction.customId === "welcome:edit-modal") {
    const state = welcomePanels.get(panelStateKey(interaction));
    if (!state) return interaction.reply({ content: "El panel expiró. Ejecuta /bienvenida de nuevo.", ephemeral: true });
    const title = interaction.fields.getTextInputValue("title").trim();
    const message = interaction.fields.getTextInputValue("message").trim();
    const color = interaction.fields.getTextInputValue("color").trim();
    const imageUrl = interaction.fields.getTextInputValue("image").trim();
    if (color && !validColor(color)) return interaction.reply({ content: "Color inválido; escribe #RRGGBB.", ephemeral: true });
    if (imageUrl && !/^https?:\/\//i.test(imageUrl)) return interaction.reply({ content: "La URL debe comenzar con http:// o https://.", ephemeral: true });
    Object.assign(state, { title: title || "¡Bienvenido!", message: message || "¡Hola {user}, bienvenido/a a {server}! Ahora somos {memberCount} miembros.", color: color || state.color });
    if (imageUrl) { state.imageUrl = imageUrl; state.imageMode = "custom"; }
    await interaction.reply({ content: "Cambios aplicados al panel. Usa Vista previa y luego guarda.", ephemeral: true });
    await state.panelMessage?.edit({ embeds: [panelEmbed(state)], components: panelRows(state) }).catch(console.error);
  }
}

// Welcome event needs the privileged Guild Members intent, enabled in the Developer Portal too.
const originalLogin = discord.Client.prototype.login;
discord.Client.prototype.login = function loginWithMemberIntent(...args) {
  this.options.intents.add(GatewayIntentBits.GuildMembers);
  return originalLogin.apply(this, args);
};
const originalOn = discord.Client.prototype.on;
discord.Client.prototype.on = function onWithWelcomeAndServerinfo(event, listener) {
  let wrapped = listener;
  if (event === "interactionCreate" && typeof listener === "function") {
    wrapped = function ignoreServerinfoPagination(interaction, ...args) {
      if (interaction?.isButton?.() && /^serverinfo:(roles|emojis):(prev|next)$/.test(interaction.customId)) return;
      return listener.call(this, interaction, ...args);
    };
  }
  const result = originalOn.call(this, event, wrapped);
  if (event === "interactionCreate" && !this.__welcomeServerInfoListener) {
    this.__welcomeServerInfoListener = true;
    originalOn.call(this, "interactionCreate", async (interaction) => {
      try { if (await handleServerInfoButton(interaction)) return; await handleWelcomeCommand(interaction); }
      catch (error) { console.error("Bienvenida:", error); if (!interaction.replied && !interaction.deferred) interaction.reply({ content: "Ocurrió un error en el panel de bienvenida.", ephemeral: true }).catch(() => {}); }
    });
  }
  if (event === "guildMemberAdd" && !this.__welcomeMemberListener) {
    this.__welcomeMemberListener = true;
    originalOn.call(this, "guildMemberAdd", async (member) => {
      const config = welcomeConfigs[member.guild.id];
      if (config?.channelId) {
        const channel = member.guild.channels.cache.get(config.channelId) || await member.guild.channels.fetch(config.channelId).catch(() => null);
        if (channel?.isTextBased?.()) await channel.send({ embeds: [renderWelcome(config, member)], allowedMentions: { users: [member.id], roles: config.roleId ? [config.roleId] : [], parse: [] } }).catch((error) => console.error(`No se pudo enviar bienvenida a ${member.id}:`, error));
      }
      if (config?.dmWelcome) await member.send({ embeds: [welcomeDmEmbed(member)], allowedMentions: { users: [member.id], parse: [] } }).catch((error) => console.warn(`No se pudo enviar bienvenida por DM a ${member.id}:`, error.message));
    });
  }
  return result;
};
