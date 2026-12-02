require("dotenv").config();
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

let ffmpegPath;
try { ffmpegPath = require("ffmpeg-static"); } catch (error) { console.error("ffmpeg-static no disponible:", error.message); }
if (ffmpegPath) process.env.FFMPEG_PATH = ffmpegPath;

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, ComponentType,
  EmbedBuilder, GatewayIntentBits, PermissionFlagsBits, StringSelectMenuBuilder
} = require("discord.js");
const {
  AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState,
  joinVoiceChannel, StreamType, VoiceConnectionStatus
} = require("@discordjs/voice");
const { EdgeTTS } = require("node-edge-tts");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates]
});
const prefix = process.env.BOT_PREFIX || "!";
const COLORS = { success: 0x7d8590, error: 0xed4245, info: 0x5865f2 };
const ITEMS_PER_PAGE = 15;
const readers = new Map();

function makeEmbed(title, description, color = COLORS.success) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp();
}

async function lockChannel(channel, locked) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
    SendMessages: locked ? false : null, AddReactions: locked ? false : null,
    CreatePublicThreads: locked ? false : null, CreatePrivateThreads: locked ? false : null
  });
}

async function purgeChannel(channel, amount) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  if (!Number.isInteger(amount) || amount < 1 || amount > 200) throw new Error("La cantidad debe estar entre 1 y 200.");
  const messages = [...(await channel.messages.fetch({ limit: amount })).values()];
  let deleted = 0;
  for (let i = 0; i < messages.length; i += 100) deleted += (await channel.bulkDelete(messages.slice(i, i + 100), true)).size;
  return deleted;
}

async function stopReader(guildId) {
  const session = readers.get(guildId);
  if (!session) return false;
  readers.delete(guildId);
  clearInterval(session.retryTimer);
  session.player.stop(true);
  if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) session.connection.destroy();
  return true;
}

function startConnection(guild, channel, oldQueue = Promise.resolve()) {
  const connection = joinVoiceChannel({
    channelId: channel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true, selfMute: false, group: `reader-${guild.id}`
  });
  const player = createAudioPlayer();
  connection.subscribe(player);
  const session = { channelId: channel.id, connection, player, queue: oldQueue, retryTimer: null, rebuilding: false };
  readers.set(guild.id, session);

  connection.on("error", (error) => console.error(`[lector ${guild.id}] connection error`, error));
  connection.on("stateChange", (oldState, newState) => console.log(`[lector ${guild.id}] ${oldState.status} -> ${newState.status}`));
  player.on("error", (error) => console.error(`[lector ${guild.id}] player error`, error));

  // Keep the connection alive and rebuild it if the voice gateway destroys it.
  session.retryTimer = setInterval(() => {
    if (readers.get(guild.id) !== session || session.rebuilding) return;
    if (connection.state.status === VoiceConnectionStatus.Disconnected) {
      session.rebuilding = true;
      connection.rejoin({ channelId: channel.id });
      setTimeout(() => { session.rebuilding = false; }, 5000).unref?.();
    } else if (connection.state.status === VoiceConnectionStatus.Destroyed) {
      session.rebuilding = true;
      clearInterval(session.retryTimer);
      startConnection(guild, channel, session.queue);
    }
  }, 5000);
  session.retryTimer.unref?.();
  return session;
}

async function connectReader(interaction) {
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id);
  const channel = interaction.options.getChannel("channel") || member.voice.channel;
  if (!channel || channel.type !== ChannelType.GuildVoice) throw new Error("Únete a un canal de voz o selecciónalo al usar /lector.");
  const botMember = await guild.members.fetchMe();
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    throw new Error("El bot necesita Ver canal, Conectar y Hablar en el canal seleccionado.");
  }
  await stopReader(guild.id);
  const session = startConnection(guild, channel);
  try {
    await entersState(session.connection, VoiceConnectionStatus.Ready, 30_000);
  } catch (error) {
    console.error(`[lector ${guild.id}] voice handshake failed`, error);
    await stopReader(guild.id);
    throw new Error("Discord no completó la conexión. Comprueba los permisos y que el hosting permita UDP saliente para Discord Voice.");
  }
  return { channel, session };
}

function sanitizeForSpeech(text) {
  return text.replace(/https?:\/\/\S+/gi, " enlace omitido ")
    .replace(/<@!?\d+>/g, " mención ").replace(/<@&\d+>/g, " rol mencionado ")
    .replace(/<#\d+>/g, " canal mencionado ").replace(/@everyone|@here/gi, " mención general ")
    .replace(/<a?:\w+:\d+>/g, " emoji ").replace(/```[\s\S]*?```|`([^`]*)`/g, "$1")
    .replace(/[*_~|]/g, "").replace(/\s+/g, " ").trim().slice(0, 350);
}

function speakMessage(message, session) {
  const text = sanitizeForSpeech(message.content || "");
  if (!text || text.startsWith(prefix) || session.pending >= 8) return;
  session.pending = (session.pending || 0) + 1;
  session.queue = session.queue.then(async () => {
    if (readers.get(message.guild.id) !== session) return;
    const audioFile = path.join(os.tmpdir(), `tts-${crypto.randomUUID()}.mp3`);
    try {
      // A neural voice may be selected freely; Edge TTS returns MP3 which FFmpeg decodes for Discord.
      const tts = new EdgeTTS({ voice: "es-MX-JorgeNeural", lang: "es-MX", outputFormat: "audio-24khz-48kbitrate-mono-mp3" });
      await tts.ttsPromise(`${message.member?.displayName || message.author.username}: ${text}`, audioFile);
      if (readers.get(message.guild.id) !== session) return;
      await entersState(session.connection, VoiceConnectionStatus.Ready, 30_000);
      session.player.play(createAudioResource(audioFile, { inputType: StreamType.Arbitrary }));
      await entersState(session.player, AudioPlayerStatus.Playing, 15_000);
      await entersState(session.player, AudioPlayerStatus.Idle, 120_000);
      console.log(`[lector ${message.guild.id}] leído: ${message.id}`);
    } catch (error) {
      console.error(`[lector ${message.guild.id}] no se pudo sintetizar/reproducir`, error);
    } finally {
      await fs.unlink(audioFile).catch(() => {});
      session.pending = Math.max(0, session.pending - 1);
    }
  }).catch((error) => console.error("Error en cola TTS:", error));
}

function serverInfoEmbed(guild, owner, channelCount) {
  const verification = ["Ninguna", "Baja", "Media", "Alta", "Muy alta"][guild.verificationLevel] || "Desconocida";
  return new EmbedBuilder().setTitle(`Información de ${guild.name}`).setColor(COLORS.info).setThumbnail(guild.iconURL({ size: 256 }))
    .addFields(
      { name: "Propietario", value: `<@${owner.id}> (${owner.user.tag})`, inline: false },
      { name: "ID", value: guild.id, inline: true }, { name: "Miembros", value: `${guild.memberCount}`, inline: true },
      { name: "Boosts", value: `${guild.premiumSubscriptionCount ?? 0} (nivel ${guild.premiumTier})`, inline: true },
      { name: "Roles", value: `${guild.roles.cache.filter((r) => r.id !== guild.id).size}`, inline: true },
      { name: "Canales", value: `${channelCount}`, inline: true }, { name: "Verificación", value: verification, inline: true },
      { name: "Seguridad 2FA", value: guild.mfaLevel ? "Requerida para moderadores" : "No requerida para moderadores", inline: true },
      { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
    ).setTimestamp();
}

function sectionMenu() {
  return [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("serverinfo:select").setPlaceholder("Selecciona una sección")
    .addOptions({ label: "Servidor", value: "server" }, { label: "Roles", value: "roles" }, { label: "Emojis", value: "emojis" }))];
}
function listingEmbed(guild, type, items, page) {
  const offset = page * ITEMS_PER_PAGE;
  const visible = items.slice(offset, offset + ITEMS_PER_PAGE);
  const lines = type === "roles" ? visible.map((r, i) => `**${offset + i + 1}.** ${r} — posición ${r.position}`) : visible.map((e, i) => `**${offset + i + 1}.** ${e} — :${e.name}:${e.animated ? " (animado)" : ""}`);
  return new EmbedBuilder().setColor(COLORS.info).setTitle(`${type === "roles" ? "Roles" : "Emojis"} de ${guild.name}`).setDescription(lines.join("\n") || `No hay ${type}.`).setFooter({ text: `${items.length} ${type} • Página ${page + 1}/${Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE))}` });
}
function pageButtons(type, page, total) {
  const pages = Math.max(1, Math.ceil(total / ITEMS_PER_PAGE));
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`serverinfo:${type}:prev`).setLabel("‹").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`serverinfo:${type}:next`).setLabel("›").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
  )];
}

async function cookieGame(interaction) {
  const embed = new EmbedBuilder().setColor(COLORS.info).setDescription("Click the cookie in **[ 5 ]**");
  await interaction.reply({ embeds: [embed] });
  const gameMessage = await interaction.fetchReply();
  for (let n = 4; n >= 0; n--) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    embed.setDescription(`Click the cookie in **[ ${n} ]**`);
    await gameMessage.edit({ embeds: [embed] }).catch(() => {});
  }
  const cookie = new ButtonBuilder().setCustomId(`cookie:${gameMessage.id}`).setEmoji("🍪").setStyle(ButtonStyle.Primary);
  embed.setDescription("Click the cookie!");
  await gameMessage.edit({ embeds: [embed], components: [new ActionRowBuilder().addComponents(cookie)] });
  const collector = gameMessage.createMessageComponentCollector({ componentType: ComponentType.Button, time: 60_000, max: 1 });
  collector.on("collect", async (click) => {
    embed.setDescription(`<@${click.user.id}> clicked the cookie first! 🍪`);
    await click.update({ embeds: [embed], components: [new ActionRowBuilder().addComponents(ButtonBuilder.from(cookie).setDisabled(true))] });
  });
  collector.on("end", async (collected) => {
    if (collected.size) return;
    embed.setDescription("Nobody clicked the cookie in time. 🍪");
    await gameMessage.edit({ embeds: [embed], components: [new ActionRowBuilder().addComponents(ButtonBuilder.from(cookie).setDisabled(true))] }).catch(() => {});
  });
}

client.once("ready", () => console.log(`${client.user.tag} conectado; MessageContent intent debe estar habilitado en Developer Portal.`));

client.on("interactionCreate", async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith("serverinfo:")) return interaction.reply({ content: "Usa el selector de /serverinfo.", ephemeral: true });
  if (interaction.isStringSelectMenu() && interaction.customId === "serverinfo:select") {
    try {
      await interaction.deferReply({ ephemeral: true });
      const guild = interaction.guild;
      const type = interaction.values[0];
      if (type === "server") {
        const [owner, channels] = await Promise.all([guild.fetchOwner(), guild.channels.fetch()]);
        return interaction.editReply({ embeds: [serverInfoEmbed(guild, owner, channels.size)], components: [] });
      }
      const [roles, emojis] = await Promise.all([guild.roles.fetch(), guild.emojis.fetch()]);
      const items = type === "roles" ? [...roles.values()].filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position) : [...emojis.values()].sort((a, b) => a.name.localeCompare(b.name));
      const msg = await interaction.editReply({ embeds: [listingEmbed(guild, type, items, 0)], components: pageButtons(type, 0, items.length) });
      let page = 0;
      const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button, time: 300_000 });
      collector.on("collect", async (click) => {
        if (click.user.id !== interaction.user.id) return click.reply({ content: "Este panel privado pertenece a otra persona.", ephemeral: true });
        page = click.customId.endsWith(":prev") ? Math.max(0, page - 1) : Math.min(Math.ceil(items.length / ITEMS_PER_PAGE) - 1, page + 1);
        await click.update({ embeds: [listingEmbed(guild, type, items, page)], components: pageButtons(type, page, items.length) });
      });
      collector.on("end", () => interaction.editReply({ components: [] }).catch(() => {}));
    } catch (error) { console.error("serverinfo error:", error); }
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === "cookiegame") return cookieGame(interaction);
    if (interaction.commandName === "lector") {
      await interaction.deferReply({ ephemeral: true });
      const { channel } = await connectReader(interaction);
      return interaction.editReply({ embeds: [makeEmbed("Lector conectado", `Estoy en ${channel}. Leeré solo los mensajes escritos en el chat de este canal. Usa /detenerlector para salir.`)] });
    }
    if (interaction.commandName === "detenerlector") {
      const stopped = await stopReader(interaction.guildId);
      return interaction.reply({ embeds: [makeEmbed(stopped ? "Lector detenido" : "Lector inactivo", stopped ? "Salí del canal de voz." : "No había lector activo.")], ephemeral: true });
    }
    if (interaction.commandName === "ban" || interaction.commandName === "kick") {
      const ban = interaction.commandName === "ban";
      if (!interaction.memberPermissions?.has(ban ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes el permiso requerido.", COLORS.error)], ephemeral: true });
      const user = interaction.options.getUser("usuario", true);
      const reason = interaction.options.getString("razon") || `Acción por ${interaction.user.tag}`;
      await interaction.deferReply();
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (ban) await interaction.guild.members.ban(user.id, { reason });
      else if (member) await member.kick(reason);
      else throw new Error("El usuario no es miembro de este servidor.");
      return interaction.editReply({ embeds: [makeEmbed(ban ? "Usuario baneado" : "Usuario expulsado", `${interaction.user} ha ${ban ? "baneado" : "expulsado"} a ${user}.`)] });
    }
    if (interaction.commandName === "lock" || interaction.commandName === "unlock") {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar canales.", COLORS.error)], ephemeral: true });
      await interaction.deferReply();
      const channel = interaction.options.getChannel("channel") || interaction.channel;
      await lockChannel(channel, interaction.commandName === "lock");
      return interaction.editReply({ embeds: [makeEmbed("Listo", `${interaction.commandName === "lock" ? "Bloqueado" : "Desbloqueado"} ${channel}.`)] });
    }
    if (interaction.commandName === "purge") {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar mensajes.", COLORS.error)], ephemeral: true });
      await interaction.deferReply({ ephemeral: true });
      const count = await purgeChannel(interaction.channel, interaction.options.getInteger("amount", true));
      return interaction.editReply({ embeds: [makeEmbed("Limpieza completada", `Se eliminaron ${count} mensajes.`)] });
    }
    if (interaction.commandName === "serverinfo") {
      await interaction.deferReply();
      const [owner, channels] = await Promise.all([interaction.guild.fetchOwner(), interaction.guild.channels.fetch()]);
      return interaction.editReply({ embeds: [serverInfoEmbed(interaction.guild, owner, channels.size)], components: sectionMenu() });
    }
  } catch (error) {
    console.error("Command error:", error);
    const response = { embeds: [makeEmbed("No se pudo completar el comando", error.message || "Error inesperado.", COLORS.error)] };
    if (interaction.deferred || interaction.replied) await interaction.editReply({ ...response, components: [] }).catch(() => {});
    else await interaction.reply({ ...response, ephemeral: true }).catch(() => {});
  }
});

client.on("messageCreate", async (message) => {
  if (!message.guild) return;
  const reader = readers.get(message.guild.id);
  // Voice-channel chat messages use the voice channel's own channel ID. Never read elsewhere.
  if (reader && message.channelId === reader.channelId) {
    if (message.author.bot) return;
    console.log(`[lector ${message.guild.id}] recibido mensaje ${message.id}, contenido=${Boolean(message.content)}`);
    if (!message.content && !message.attachments.size) {
      console.warn("Mensaje sin contenido legible: habilita Message Content Intent en Discord Developer Portal.");
    } else if (message.content) speakMessage(message, reader);
  }
  if (message.author.bot) return;
  const [raw, ...args] = message.content.trim().split(/\s+/);
  if (!raw?.toLowerCase().startsWith(prefix)) return;
  const command = raw.slice(prefix.length).toLowerCase();
  try {
    if (command === "ban" || command === "kick") {
      const ban = command === "ban";
      if (!message.member.permissions.has(ban ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes el permiso requerido.", COLORS.error)] });
      if (!message.reference?.messageId) return message.reply({ embeds: [makeEmbed("Responde a un mensaje", `Responde al usuario con ${prefix}${command}.`, COLORS.error)] });
      const target = (await message.fetchReference()).author;
      const member = await message.guild.members.fetch(target.id).catch(() => null);
      if (ban) await message.guild.members.ban(target.id, { reason: args.join(" ") || `Por ${message.author.tag}` });
      else if (member) await member.kick(args.join(" ") || `Por ${message.author.tag}`);
      else return message.reply({ embeds: [makeEmbed("Error", "El usuario ya no está en el servidor.", COLORS.error)] });
      return message.reply({ embeds: [makeEmbed(ban ? "Usuario baneado" : "Usuario expulsado", `${message.author} ha ${ban ? "baneado" : "expulsado"} a <@${target.id}>.`)] });
    }
    if (command === "lock" || command === "unlock") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar canales.", COLORS.error)] });
      const channel = message.mentions.channels.first() || message.channel;
      await lockChannel(channel, command === "lock");
      return message.reply({ embeds: [makeEmbed("Listo", `${command === "lock" ? "Bloqueado" : "Desbloqueado"} ${channel}.`)] });
    }
    if (command === "purge") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar mensajes.", COLORS.error)] });
      const count = Number(args[0]);
      if (!/^\d+$/.test(args[0] || "") || count < 1 || count > 200) return message.reply({ embeds: [makeEmbed("Cantidad requerida", `Usa ${prefix}purge <cantidad> (1-200).`, COLORS.error)] });
      const deleted = await purgeChannel(message.channel, count);
      return message.channel.send({ embeds: [makeEmbed("Limpieza completada", `Se eliminaron ${deleted} mensajes.`)] });
    }
  } catch (error) {
    console.error("Prefix command error:", error);
    await message.reply({ embeds: [makeEmbed("No se pudo completar el comando", error.message || "Error inesperado.", COLORS.error)] }).catch(() => {});
  }
});

if (!process.env.DISCORD_TOKEN) { console.error("Falta configurar DISCORD_TOKEN."); process.exit(1); }
client.login(process.env.DISCORD_TOKEN);
