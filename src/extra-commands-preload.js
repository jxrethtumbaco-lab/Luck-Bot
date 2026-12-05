// Extra slash and prefix commands: translation, avatar viewer, and interactive help.
const discord = require("discord.js");
const {
  ActionRowBuilder, ApplicationCommandOptionType, ApplicationCommandType,
  ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, REST
} = discord;

const LANGUAGES = [
  { name: "Español [Spanish]", value: "es", label: "Español" },
  { name: "Inglés [English]", value: "en", label: "Inglés" },
  { name: "Árabe [عربي]", value: "ar", label: "Árabe" },
  { name: "Francés [Français]", value: "fr", label: "Francés" },
  { name: "Portugués [Português]", value: "pt", label: "Portugués" }
];
const LANGUAGE_BY_CODE = new Map(LANGUAGES.map((language) => [language.value, language]));
const HELP_PAGES = [
  {
    label: "General", value: "general", title: "Comandos generales",
    description: "`/ayuda` o `/help` — abre este menú interactivo.\n`/avatar [usuario]` o `!avatar` — muestra y permite descargar un avatar en alta calidad.\n`/traducir mensaje idioma` — traduce el texto al idioma elegido.\n`Traducir mensaje` — clic derecho en un mensaje → Aplicaciones para traducirlo.\n`/userinfo [usuario]` — consulta la ficha de un miembro.\n`/serverinfo` — muestra información, roles y emojis del servidor.\n`/afk [motivo]` o `!afk [motivo]` — activa tu estado AFK."
  },
  {
    label: "Moderación", value: "moderation", title: "Comandos de moderación",
    description: "`/ban usuario [razón]` — banea a un miembro.\n`/kick usuario [razón]` — expulsa a un miembro.\n`/mute usuario duración [razón]` — silencia temporalmente a un miembro.\n`/unmute usuario [razón]` — quita el silencio.\n`/purge cantidad` — elimina mensajes recientes.\n`/lock [channel]` y `/unlock [channel]` — bloquea o desbloquea un canal."
  },
  {
    label: "Servidor", value: "server", title: "Configuración y comunidad",
    description: "`/bienvenida` — configura los mensajes de bienvenida y el DM opcional.\n`/quitar-bienvenida` — elimina la configuración de bienvenida.\n`/autorole` — configura la asignación automática de roles.\n`/ticket configurar` y `/ticket panel` — configura y publica el panel de soporte.\n`/sorteo` — crea un sorteo.\n`/cookiegame` — juega a pulsar la 🍪.\n`/lector` y `/detenerlector` — inicia o detiene la lectura de mensajes en voz."
  }
];

function commandDefinitions() {
  const languages = LANGUAGES.map(({ name, value }) => ({ name, value }));
  const slash = ["ayuda", "help"].map((name) => ({ name, description: "Muestra el menú interactivo de comandos" }));
  slash.push(
    { name: "traducir", description: "Traduce texto al idioma que elijas", options: [
      { name: "mensaje", description: "Texto que quieres traducir", type: ApplicationCommandOptionType.String, required: true, max_length: 1800 },
      { name: "idioma", description: "Idioma de destino", type: ApplicationCommandOptionType.String, required: true, choices: languages }
    ] },
    { name: "avatar", description: "Muestra el avatar en alta calidad", options: [
      { name: "usuario", description: "Miembro cuyo avatar quieres ver (opcional)", type: ApplicationCommandOptionType.User, required: false }
    ] },
    { name: "Traducir mensaje", type: ApplicationCommandType.Message }
  );
  return slash;
}

// Register for both global deployment and legacy guild-command deployment.
if (REST?.prototype?.put && !REST.prototype.__extraCommandsRegistered) {
  const originalPut = REST.prototype.put;
  REST.prototype.put = function putWithExtraCommands(route, options = {}) {
    const isCommandRoute = typeof route === "string"
      && /\/applications\/[^/]+\/(?:guilds\/[^/]+\/)?commands$/.test(route);
    if (isCommandRoute && Array.isArray(options.body)) {
      const body = [...options.body];
      const existing = new Set(body.map((command) => command.name));
      for (const command of commandDefinitions()) if (!existing.has(command.name)) body.push(command);
      options = { ...options, body };
    }
    return originalPut.call(this, route, options);
  };
  REST.prototype.__extraCommandsRegistered = true;
}

function helpEmbed(pageValue) {
  const page = HELP_PAGES.find((item) => item.value === pageValue) || HELP_PAGES[0];
  return new EmbedBuilder().setColor(0x5865f2).setTitle(page.title).setDescription(page.description)
    .setFooter({ text: "Selecciona una categoría. Solo quien abrió el menú puede usar sus botones." });
}
function helpComponents() {
  return [new ActionRowBuilder().addComponents(HELP_PAGES.map((page) => new ButtonBuilder()
    .setCustomId(`help:${page.value}`).setLabel(page.label).setStyle(ButtonStyle.Secondary)))];
}
function attachHelpCollector(message, ownerId) {
  const collector = message.createMessageComponentCollector({ time: 180_000 });
  collector.on("collect", async (click) => {
    if (click.user.id !== ownerId) return click.reply({ content: "Este menú solo lo puede usar quien lo abrió.", ephemeral: true });
    const page = click.customId.split(":")[1];
    await click.update({ embeds: [helpEmbed(page)], components: helpComponents() });
  });
  collector.on("end", () => message.edit({ components: [] }).catch(() => {}));
}

function avatarEmbed(user) {
  const avatarUrl = user.displayAvatarURL({ size: 4096 });
  return new EmbedBuilder().setColor(0x5865f2).setTitle(`Avatar de ${user.username}`)
    .setDescription(`[Descargar avatar en alta calidad](${avatarUrl})`)
    .setImage(avatarUrl).setFooter({ text: "Haz clic en la imagen o en el enlace para abrirla y descargarla." });
}
async function resolvePrefixAvatar(message, args) {
  const replied = message.reference?.messageId ? await message.fetchReference().catch(() => null) : null;
  const mentioned = message.mentions.users.first();
  if (mentioned) return mentioned;
  const id = args.find((part) => /^\d{17,20}$/.test(part));
  if (id) return message.client.users.fetch(id).catch(() => null);
  if (replied) return replied.author;
  return message.author;
}

async function translateText(text, targetLanguage) {
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", "auto");
  url.searchParams.set("tl", targetLanguage);
  url.searchParams.set("dt", "t");
  url.searchParams.set("q", text.slice(0, 1800));
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "Luck-Bot/1.0" } });
  if (!response.ok) throw new Error(`El servicio de traducción respondió HTTP ${response.status}.`);
  const data = await response.json();
  const translated = Array.isArray(data?.[0]) ? data[0].map((part) => part?.[0] || "").join("").trim() : "";
  if (!translated) throw new Error("El servicio no devolvió una traducción. Inténtalo otra vez.");
  return translated;
}
function messageText(message) {
  const content = message.content?.trim();
  if (content) return content;
  const embedText = message.embeds?.map((embed) => [embed.title, embed.description].filter(Boolean).join("\n")).filter(Boolean).join("\n\n");
  return embedText || "";
}
async function sendTranslation(interaction, text, languageCode) {
  const language = LANGUAGE_BY_CODE.get(languageCode);
  if (!language) throw new Error("Selecciona un idioma válido.");
  const translated = await translateText(text, languageCode);
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle(`Traducción al ${language.label}`)
    .addFields({ name: "Original", value: text.slice(0, 1024) }, { name: "Traducción", value: translated.slice(0, 1024) });
  return interaction.editReply({ embeds: [embed] });
}

async function handleExtraInteraction(interaction) {
  if (interaction.isChatInputCommand?.()) {
    if (["ayuda", "help"].includes(interaction.commandName)) {
      await interaction.reply({ embeds: [helpEmbed("general")], components: helpComponents(), ephemeral: true });
      attachHelpCollector(await interaction.fetchReply(), interaction.user.id);
      return;
    }
    if (interaction.commandName === "avatar") {
      const user = interaction.options.getUser("usuario") || interaction.user;
      return interaction.reply({ embeds: [avatarEmbed(user)], allowedMentions: { parse: [] } });
    }
    if (interaction.commandName === "traducir") {
      const text = interaction.options.getString("mensaje", true).trim();
      const language = interaction.options.getString("idioma", true);
      await interaction.deferReply({ ephemeral: true });
      try { await sendTranslation(interaction, text, language); }
      catch (error) { console.error("/traducir:", error); await interaction.editReply({ content: error.message || "No se pudo traducir el texto.", embeds: [] }); }
      return;
    }
  }

  if (interaction.isMessageContextMenuCommand?.() && interaction.commandName === "Traducir mensaje") {
    const text = messageText(interaction.targetMessage);
    if (!text) return interaction.reply({ content: "El mensaje no contiene texto que se pueda traducir.", ephemeral: true });
    const row = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("translate:language")
      .setPlaceholder("Elige el idioma de destino").addOptions(LANGUAGES.map(({ name, value }) => ({ label: name, value }))));
    await interaction.reply({ content: `Elige el idioma para traducir el mensaje de ${interaction.targetMessage.author}:`, components: [row], ephemeral: true });
    const reply = await interaction.fetchReply();
    const collector = reply.createMessageComponentCollector({ time: 60_000, max: 1 });
    collector.on("collect", async (click) => {
      if (click.user.id !== interaction.user.id) return click.reply({ content: "Solo quien inició la traducción puede elegir el idioma.", ephemeral: true });
      await click.deferUpdate();
      try { await sendTranslation(interaction, text, click.values[0]); }
      catch (error) { console.error("Traducir mensaje:", error); await interaction.editReply({ content: error.message || "No se pudo traducir el mensaje.", components: [] }); }
    });
    collector.on("end", (_collected, reason) => {
      if (reason === "time") interaction.editReply({ content: "La selección de idioma expiró.", components: [] }).catch(() => {});
    });
  }
}

const originalOn = discord.Client.prototype.on;
discord.Client.prototype.on = function onWithExtraCommands(event, listener) {
  const result = originalOn.call(this, event, listener);
  if (event === "interactionCreate" && !this.__extraCommandsInteractionWired) {
    this.__extraCommandsInteractionWired = true;
    originalOn.call(this, "interactionCreate", (interaction) => {
      handleExtraInteraction(interaction).catch((error) => {
        console.error("Comando extra:", error);
        if (!interaction.replied && !interaction.deferred) interaction.reply({ content: "No se pudo completar el comando.", ephemeral: true }).catch(() => {});
      });
    });
  }
  if (event === "messageCreate" && !this.__extraCommandsPrefixWired) {
    this.__extraCommandsPrefixWired = true;
    originalOn.call(this, "messageCreate", async (message) => {
      if (!message.guild || message.author.bot) return;
      const prefix = process.env.BOT_PREFIX || "!";
      const trimmed = message.content.trim();
      if (!trimmed.toLowerCase().startsWith(prefix.toLowerCase())) return;
      const [raw, ...args] = trimmed.slice(prefix.length).split(/\s+/);
      const command = raw?.toLowerCase();
      if (command === "avatar") {
        const user = await resolvePrefixAvatar(message, args);
        if (!user) return message.reply("No encontré ese usuario.");
        return message.reply({ embeds: [avatarEmbed(user)], allowedMentions: { parse: [] } });
      }
      if (command === "ayuda" || command === "help") {
        const sent = await message.reply({ embeds: [helpEmbed("general")], components: helpComponents() });
        attachHelpCollector(sent, message.author.id);
      }
    });
  }
  return result;
};
