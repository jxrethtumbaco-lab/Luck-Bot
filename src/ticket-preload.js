const {
  Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  RoleSelectMenuBuilder, ChannelSelectMenuBuilder, ModalBuilder, TextInputBuilder,
  TextInputStyle, ChannelType, PermissionFlagsBits
} = require("discord.js");
const fs = require("node:fs/promises");
const path = require("node:path");

const CONFIG_FILE = path.join(process.env.TICKET_DATA_DIR || process.cwd(), "ticket-config.json");
const DEFAULT_WELCOME = "Describe tu solicitud y el equipo te atenderá aquí.";
const CLOSE_DELAY_MS = 10_000;
const originalLogin = Client.prototype.login;

function installTicketHandlers(client) {
  if (client.__ticketHandlersInstalled) return;
  client.__ticketHandlersInstalled = true;
  const configs = new Map();
  const creationQueues = new Map();
  const closingTickets = new Map();
  const claimedTickets = new Map();

  const getConfig = (guildId) => configs.get(guildId) || {
    supportRoleIds: [], categoryId: null, panelChannelId: null, welcomeMessage: ""
  };
  const saveConfig = async (guildId, config) => {
    configs.set(guildId, config);
    await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true });
    await fs.writeFile(CONFIG_FILE, JSON.stringify(Object.fromEntries(configs), null, 2), "utf8");
  };
  const loadConfig = async () => {
    try {
      const data = JSON.parse(await fs.readFile(CONFIG_FILE, "utf8"));
      for (const [guildId, value] of Object.entries(data)) {
        configs.set(guildId, {
          supportRoleIds: Array.isArray(value.supportRoleIds) ? value.supportRoleIds.slice(0, 5) : [],
          categoryId: typeof value.categoryId === "string" ? value.categoryId : null,
          panelChannelId: typeof value.panelChannelId === "string" ? value.panelChannelId : null,
          welcomeMessage: typeof value.welcomeMessage === "string" ? value.welcomeMessage.slice(0, 1800) : ""
        });
      }
    } catch (error) {
      if (error.code !== "ENOENT") console.error("[tickets] No se pudo leer ticket-config.json:", error);
    }
  };
  const canManageTickets = (interaction) => interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels);
  const isTicketStaff = (interaction) => {
    const member = interaction.member;
    return Boolean(member?.roles?.cache && getConfig(interaction.guildId).supportRoleIds.some((id) => member.roles.cache.has(id)));
  };
  const canCloseTicket = (interaction, openerId) =>
    interaction.user.id === openerId || isTicketStaff(interaction) || canManageTickets(interaction);

  const configurationEmbed = (guildId, note = "") => {
    const config = getConfig(guildId);
    const roles = config.supportRoleIds.length ? config.supportRoleIds.map((id) => `<@&${id}>`).join(", ") : "Sin roles asignados";
    const category = config.categoryId ? `<#${config.categoryId}>` : "Se creará automáticamente **TicKet**";
    const panelChannel = config.panelChannelId ? `<#${config.panelChannelId}>` : "Se publicará donde ejecutes `/ticket panel`";
    const welcome = config.welcomeMessage || DEFAULT_WELCOME;
    return new EmbedBuilder().setColor(0x5865f2).setTitle("Configuración privada de tickets")
      .setDescription(`${note ? `${note}\n\n` : ""}**Roles de soporte (máximo 5):** ${roles}\n**Categoría de tickets:** ${category}\n**Canal para publicar el panel:** ${panelChannel}\n**Mensaje de bienvenida:**\n${welcome.slice(0, 700)}\n\nSelecciona roles, categoría y canal; usa el botón para editar la bienvenida. Los cambios se guardan automáticamente.`);
  };
  const configurationComponents = () => {
    const roles = new RoleSelectMenuBuilder().setCustomId("ticket:config:roles")
      .setPlaceholder("Selecciona hasta 5 roles de soporte").setMinValues(1).setMaxValues(5);
    const category = new ChannelSelectMenuBuilder().setCustomId("ticket:config:category")
      .setPlaceholder("Categoría donde se crearán los tickets").setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(1);
    const panelChannel = new ChannelSelectMenuBuilder().setCustomId("ticket:config:panel-channel")
      .setPlaceholder("Canal donde se publicará el panel").setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1);
    const actions = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("ticket:config:welcome").setLabel("Editar bienvenida").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("ticket:config:clear-roles").setLabel("Quitar roles").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("ticket:config:clear-category").setLabel("Categoría TicKet").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("ticket:config:clear-panel-channel").setLabel("Canal actual").setStyle(ButtonStyle.Secondary)
    );
    return [new ActionRowBuilder().addComponents(roles), new ActionRowBuilder().addComponents(category), new ActionRowBuilder().addComponents(panelChannel), actions];
  };

  async function nextTicketNumber(guild) {
    await guild.channels.fetch();
    let highest = 0;
    for (const channel of guild.channels.cache.values()) {
      const match = channel.name?.match(/^(\d+)-ticket-/i);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
    if (highest >= 100000) throw new Error("Se alcanzó el límite de 100000 tickets.");
    return highest + 1;
  }
  function safeChannelPart(value) {
    return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "usuario";
  }
  async function createTicket(interaction, label) {
    const guild = interaction.guild;
    const config = getConfig(guild.id);
    const botMember = await guild.members.fetchMe();
    if (!botMember.permissions.has(PermissionFlagsBits.ManageChannels)) throw new Error("El bot necesita Gestionar canales para crear tickets.");

    let category = null;
    if (config.categoryId) {
      category = await guild.channels.fetch(config.categoryId).catch(() => null);
      if (!category || category.type !== ChannelType.GuildCategory) throw new Error("La categoría configurada ya no existe. Ejecuta /ticket configurar.");
    } else {
      category = guild.channels.cache.find((channel) => channel.type === ChannelType.GuildCategory && channel.name.toLowerCase() === "ticket");
      if (!category) category = await guild.channels.create({
        name: "TicKet", type: ChannelType.GuildCategory,
        reason: `Categoría automática solicitada por ${interaction.user.tag}`
      });
    }

    const roleIds = config.supportRoleIds.filter((id) => guild.roles.cache.has(id));
    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
      { id: botMember.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
      ...roleIds.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }))
    ];
    const number = await nextTicketNumber(guild);
    const channelName = `${number}-ticket-${safeChannelPart(interaction.user.username)}`.slice(0, 100);
    const ticketChannel = await guild.channels.create({
      name: channelName, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: overwrites,
      topic: `Ticket ${number} | Abierto por ${interaction.user.id} | Tipo: ${label}`,
      reason: `Ticket de soporte ${number} abierto por ${interaction.user.tag}`
    });
    const claimButton = new ButtonBuilder().setCustomId(`ticket:claim:${interaction.user.id}`)
      .setLabel("Reclamar ticket").setEmoji("🙋").setStyle(ButtonStyle.Success);
    const closeButton = new ButtonBuilder().setCustomId(`ticket:close:${interaction.user.id}`)
      .setLabel("Cerrar ticket").setEmoji("🔒").setStyle(ButtonStyle.Danger);
    const roleMentions = roleIds.map((id) => `<@&${id}>`).join(" ");
    const welcomeEmbed = new EmbedBuilder().setColor(0x5865f2).setTitle(`🎫 ${label}`)
      .setDescription((config.welcomeMessage || DEFAULT_WELCOME).slice(0, 4000))
      .addFields({ name: "Abierto por", value: `${interaction.user}`, inline: true }, { name: "Ticket", value: `#${number}`, inline: true })
      .setFooter({ text: "El equipo de soporte te atenderá aquí." }).setTimestamp();
    const claimEmbed = new EmbedBuilder().setColor(0x95a5a6).setDescription("Ticket sin reclamar. Un miembro del equipo puede reclamarlo.");
    const message = await ticketChannel.send({
      content: roleMentions || "",
      embeds: [welcomeEmbed, claimEmbed],
      components: [new ActionRowBuilder().addComponents(claimButton, closeButton)],
      allowedMentions: { users: [interaction.user.id], roles: roleIds }
    });
    claimedTickets.set(ticketChannel.id, { messageId: message.id, claimerId: null });
    return ticketChannel;
  }

  async function beginTicketClose(interaction, openerId) {
    const channel = interaction.channel;
    if (!canCloseTicket(interaction, openerId)) return interaction.reply({ content: "Solo quien abrió el ticket o el equipo de soporte puede cerrarlo.", ephemeral: true });
    if (closingTickets.has(channel.id)) return interaction.reply({ content: "El cierre de este ticket ya está en cuenta regresiva.", ephemeral: true });

    await interaction.deferUpdate();
    const closedBy = interaction.user;
    const cancelButton = new ButtonBuilder().setCustomId(`ticket:cancel-close:${channel.id}`)
      .setLabel("Detener cierre").setEmoji("🛑").setStyle(ButtonStyle.Secondary);
    const countdownEmbed = (seconds, cancelled = false) => new EmbedBuilder()
      .setColor(cancelled ? 0x57f287 : 0xed4245).setTitle(cancelled ? "Cierre cancelado" : "Cierre de ticket")
      .setDescription(cancelled ? `El cierre fue cancelado por ${closedBy}. El ticket permanece abierto.` : `Este ticket se cerrará en **${seconds} segundos** por ${closedBy}.`)
      .setTimestamp();
    const countdownMessage = await channel.send({ embeds: [countdownEmbed(10)], components: [new ActionRowBuilder().addComponents(cancelButton)], allowedMentions: { users: [closedBy.id] } });
    const closing = { openerId, closedById: closedBy.id, message: countdownMessage, endAt: Date.now() + CLOSE_DELAY_MS, interval: null, timeout: null, finalizing: false };
    closingTickets.set(channel.id, closing);

    closing.interval = setInterval(async () => {
      if (closing.finalizing || closingTickets.get(channel.id) !== closing) return;
      const secondsLeft = Math.max(1, Math.ceil((closing.endAt - Date.now()) / 1000));
      await countdownMessage.edit({ embeds: [countdownEmbed(secondsLeft)] }).catch(() => {});
    }, 1000);
    closing.interval.unref?.();

    closing.timeout = setTimeout(async () => {
      if (closingTickets.get(channel.id) !== closing || closing.finalizing) return;
      closing.finalizing = true;
      clearInterval(closing.interval);
      closingTickets.delete(channel.id);
      claimedTickets.delete(channel.id);
      const dmEmbed = new EmbedBuilder().setColor(0xed4245).setTitle("Ticket Closed")
        .setDescription(`This ticket has been closed by <@${closedBy.id}>.`)
        .addFields({ name: "Reason", value: "No reason provided", inline: false }, { name: "Ticket Name", value: channel.name, inline: true }, { name: "Server", value: interaction.guild.name, inline: true }).setTimestamp();
      await client.users.fetch(openerId).then((user) => user.send({ embeds: [dmEmbed], allowedMentions: { users: [closedBy.id] } }))
        .catch((error) => console.warn(`[tickets] no se pudo enviar DM al creador ${openerId}:`, error.message));
      await channel.delete(`Ticket cerrado por ${closedBy.tag || closedBy.username}`).catch((error) => console.error(`[tickets] no se pudo eliminar ${channel.id}:`, error));
    }, CLOSE_DELAY_MS);
    closing.timeout.unref?.();
  }

  client.on("interactionCreate", async (interaction) => {
    try {
      if (!interaction.isChatInputCommand() || interaction.commandName !== "ticket") return;
      if (!interaction.inGuild()) return interaction.reply({ content: "Los tickets solo funcionan dentro de un servidor.", ephemeral: true });
      if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales para configurar o publicar tickets.", ephemeral: true });
      const subcommand = interaction.options.getSubcommand();
      if (subcommand === "configurar") return interaction.reply({ embeds: [configurationEmbed(interaction.guildId)], components: configurationComponents(), ephemeral: true });
      if (subcommand === "panel") {
        const description = interaction.options.getString("descripcion") || "Selecciona el tipo de solicitud para abrir un ticket privado.";
        const labels = [1, 2, 3, 4].map((n) => interaction.options.getString(`boton${n}`)).filter(Boolean);
        if (!labels.length) return interaction.reply({ content: "Indica al menos un botón (boton1, boton2, boton3 o boton4).", ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        const rows = [];
        for (let offset = 0; offset < labels.length; offset += 5) {
          rows.push(new ActionRowBuilder().addComponents(labels.slice(offset, offset + 5).map((label, index) =>
            new ButtonBuilder().setCustomId(`ticket:open:${offset + index}`).setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Primary))));
        }
        const config = getConfig(interaction.guildId);
        const channel = config.panelChannelId ? await interaction.guild.channels.fetch(config.panelChannelId).catch(() => null) : interaction.channel;
        if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El canal configurado para el panel ya no existe. Ejecuta /ticket configurar.");
        const panel = await channel.send({ embeds: [new EmbedBuilder().setColor(0x5865f2).setTitle("🎫 Tickets de soporte").setDescription(description.slice(0, 4000))], components: rows });
        return interaction.editReply({ content: `Panel publicado en ${channel}: ${panel.url}` });
      }
    } catch (error) {
      console.error("[tickets] command error:", error);
      const response = { content: error.message || "No se pudo completar el comando de tickets.", ephemeral: true };
      if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => {});
      else await interaction.reply(response).catch(() => {});
    }
  });

  client.on("interactionCreate", async (interaction) => {
    try {
      if (!interaction.inGuild()) return;
      if (interaction.isModalSubmit() && interaction.customId === "ticket:config:welcome-submit") {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        const config = { ...getConfig(interaction.guildId), welcomeMessage: interaction.fields.getTextInputValue("welcome-message").trim().slice(0, 1800) };
        await saveConfig(interaction.guildId, config);
        return interaction.reply({ content: "Mensaje de bienvenida guardado. Se mostrará dentro de un embed en cada ticket.", ephemeral: true });
      }
      if (interaction.isRoleSelectMenu() && interaction.customId === "ticket:config:roles") {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        await saveConfig(interaction.guildId, { ...getConfig(interaction.guildId), supportRoleIds: interaction.values.slice(0, 5) });
        return interaction.update({ embeds: [configurationEmbed(interaction.guildId, "Roles de soporte guardados.")], components: configurationComponents() });
      }
      if (interaction.isChannelSelectMenu() && interaction.customId === "ticket:config:category") {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        await saveConfig(interaction.guildId, { ...getConfig(interaction.guildId), categoryId: interaction.values[0] });
        return interaction.update({ embeds: [configurationEmbed(interaction.guildId, "Categoría guardada.")], components: configurationComponents() });
      }
      if (interaction.isChannelSelectMenu() && interaction.customId === "ticket:config:panel-channel") {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        await saveConfig(interaction.guildId, { ...getConfig(interaction.guildId), panelChannelId: interaction.values[0] });
        return interaction.update({ embeds: [configurationEmbed(interaction.guildId, "Canal del panel guardado.")], components: configurationComponents() });
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:config:")) {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        if (interaction.customId === "ticket:config:welcome") {
          const modal = new ModalBuilder().setCustomId("ticket:config:welcome-submit").setTitle("Mensaje de bienvenida");
          const input = new TextInputBuilder().setCustomId("welcome-message").setLabel("Mensaje dentro del embed del ticket").setStyle(TextInputStyle.Paragraph)
            .setRequired(false).setMaxLength(1800).setPlaceholder(DEFAULT_WELCOME).setValue(getConfig(interaction.guildId).welcomeMessage || "");
          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }
        const config = { ...getConfig(interaction.guildId) };
        if (interaction.customId === "ticket:config:clear-roles") config.supportRoleIds = [];
        else if (interaction.customId === "ticket:config:clear-category") config.categoryId = null;
        else if (interaction.customId === "ticket:config:clear-panel-channel") config.panelChannelId = null;
        else return;
        await saveConfig(interaction.guildId, config);
        return interaction.update({ embeds: [configurationEmbed(interaction.guildId, "Configuración actualizada.")], components: configurationComponents() });
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:open:")) {
        await interaction.deferReply({ ephemeral: true });
        const index = Number(interaction.customId.split(":")[2]);
        const label = interaction.component.label || `Soporte ${index + 1}`;
        const guildId = interaction.guildId;
        const prior = creationQueues.get(guildId) || Promise.resolve();
        const task = prior.catch(() => {}).then(() => createTicket(interaction, label));
        creationQueues.set(guildId, task);
        try {
          const channel = await task;
          await interaction.editReply({ content: `Tu ticket **${channel.name}** está listo: ${channel}` });
        } finally {
          if (creationQueues.get(guildId) === task) creationQueues.delete(guildId);
        }
        return;
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:claim:")) {
        const openerId = interaction.customId.split(":")[2];
        const config = getConfig(interaction.guildId);
        const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        if (!config.supportRoleIds.length || !member || !config.supportRoleIds.some((roleId) => member.roles.cache.has(roleId))) {
          return interaction.reply({ content: "Solo los miembros con un rol de acceso configurado pueden reclamar este ticket.", ephemeral: true });
        }
        const existing = claimedTickets.get(interaction.channelId);
        if (existing?.claimerId) return interaction.reply({ content: `Este ticket ya fue reclamado por <@${existing.claimerId}>.`, ephemeral: true });
        const message = interaction.message;
        const updatedEmbeds = message.embeds.map((embed) => EmbedBuilder.from(embed));
        const claimStatus = new EmbedBuilder().setColor(0x57f287).setDescription(`This ticket was claimed by ${interaction.user}.`).setTimestamp();
        if (updatedEmbeds.length > 1) updatedEmbeds[1] = claimStatus;
        else updatedEmbeds.push(claimStatus);
        const disabledClaimButton = ButtonBuilder.from(interaction.component).setDisabled(true).setLabel("Reclamado");
        const rows = message.components.map((row) => ActionRowBuilder.from(row));
        if (rows[0]) {
          const buttons = rows[0].components.map((component) => component.customId === interaction.customId ? disabledClaimButton : ButtonBuilder.from(component));
          rows[0] = new ActionRowBuilder().addComponents(buttons);
        }
        claimedTickets.set(interaction.channelId, { messageId: message.id, claimerId: interaction.user.id });
        await interaction.update({ embeds: updatedEmbeds, components: rows, allowedMentions: { users: [interaction.user.id] } });
        return;
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:close:")) {
        const openerId = interaction.customId.split(":")[2];
        return beginTicketClose(interaction, openerId);
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:cancel-close:")) {
        const channelId = interaction.customId.split(":")[2];
        const closing = closingTickets.get(channelId);
        if (!closing) return interaction.reply({ content: "La cuenta regresiva ya terminó o fue cancelada.", ephemeral: true });
        if (!canCloseTicket(interaction, closing.openerId)) return interaction.reply({ content: "Solo quien abrió el ticket o el equipo de soporte puede detener el cierre.", ephemeral: true });
        clearTimeout(closing.timeout);
        clearInterval(closing.interval);
        closingTickets.delete(channelId);
        await interaction.deferUpdate();
        const cancelledEmbed = new EmbedBuilder().setColor(0x57f287).setTitle("Cierre cancelado").setDescription(`El cierre fue cancelado por ${interaction.user}. El ticket permanece abierto.`).setTimestamp();
        await closing.message.edit({ embeds: [cancelledEmbed], components: [] }).catch(() => {});
        return;
      }
    } catch (error) {
      console.error("[tickets] component error:", error);
      const response = { content: error.message || "No se pudo completar esa acción del ticket.", ephemeral: true };
      if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => {});
      else await interaction.reply(response).catch(() => {});
    }
  });

  void loadConfig();
}

Client.prototype.login = function ticketLogin(...args) {
  installTicketHandlers(this);
  return originalLogin.apply(this, args);
};
