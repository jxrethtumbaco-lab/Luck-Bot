// AFK state uses a clean start/return notification; duration is announced only when the user returns.
const discord = require("discord.js");
const fs = require("node:fs");
const path = require("node:path");

const activeAfkTimers = new Map();
const DURATION_PATTERN = /\nhace \d+ (?:segundo(?:s)?|minuto(?:s)?|hora(?:s)?|días?|mes(?:es)?)\.?$/i;

function formatAfkDuration(elapsedMilliseconds) {
  const seconds = Math.max(1, Math.floor(Math.max(0, elapsedMilliseconds) / 1000) + 1);
  if (seconds < 60) return `hace ${seconds} ${seconds === 1 ? "segundo" : "segundos"}`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} ${hours === 1 ? "hora" : "horas"}`;
  const days = Math.floor(hours / 24);
  if (days < 31) return `hace ${days} ${days === 1 ? "día" : "días"}`;
  const months = Math.floor(days / 31);
  return `hace ${months} ${months === 1 ? "mes" : "meses"}`;
}

function timerKey(guildId, userId) { return `${guildId}:${userId}`; }
function stopAfkTimer(key) {
  const timer = activeAfkTimers.get(key);
  if (timer) clearInterval(timer);
  activeAfkTimers.delete(key);
}
function startAfkTicker(message, guildId, userId, startedAt) {
  const key = timerKey(guildId, userId);
  stopAfkTimer(key);
  const timer = setInterval(async () => {
    const embed = message.embeds?.[0];
    if (!embed?.description || !DURATION_PATTERN.test(embed.description)) { stopAfkTimer(key); return; }
    const description = embed.description.replace(DURATION_PATTERN, `\n${formatAfkDuration(Date.now() - startedAt)}`);
    try { await message.edit({ embeds: [discord.EmbedBuilder.from(embed).setDescription(description)] }); }
    catch { stopAfkTimer(key); }
  }, 1_000);
  timer.unref?.();
  activeAfkTimers.set(key, timer);
}
function isAfkAnnouncement(options) {
  const embed = options?.embeds?.[0];
  return typeof embed?.description === "string" && /<@!?\d+> está AFK\n/i.test(embed.description) && DURATION_PATTERN.test(embed.description);
}

// Patch the existing command feature source so AFK slash and prefix commands share behavior.
const originalJsLoader = require.extensions[".js"];
require.extensions[".js"] = function loadWithAfkReturnEmbed(module, filename) {
  if (path.basename(filename) !== "command-enhancements-preload.js") return originalJsLoader(module, filename);
  let source = fs.readFileSync(filename, "utf8");
  const durationFunction = /function prettyDuration\(milliseconds\) \{[\s\S]*?\n\}/;
  if (!durationFunction.test(source)) throw new Error("No se encontró prettyDuration en command-enhancements-preload.js");
  source = source.replace(durationFunction, `function prettyDuration(milliseconds) {
  const seconds = Math.max(1, Math.floor(Math.max(0, milliseconds) / 1000) + 1);
  if (seconds < 60) return \`hace \${seconds} \${seconds === 1 ? "segundo" : "segundos"}\`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return \`hace \${minutes} \${minutes === 1 ? "minuto" : "minutos"}\`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return \`hace \${hours} \${hours === 1 ? "hora" : "horas"}\`;
  const days = Math.floor(hours / 24);
  if (days < 31) return \`hace \${days} \${days === 1 ? "día" : "días"}\`;
  const months = Math.floor(days / 31);
  return \`hace \${months} \${months === 1 ? "mes" : "meses"}\`;
}`);

  const afkSlashPattern = /if \(interaction\.isChatInputCommand\(\) && interaction\.commandName === "afk"\) \{[\s\S]*?\n  \}/;
  if (!afkSlashPattern.test(source)) throw new Error("No se encontró el manejador slash de /afk");
  source = source.replace(afkSlashPattern, `if (interaction.isChatInputCommand() && interaction.commandName === "afk") {
    const reason = interaction.options.getString("motivo")?.trim() || "Sin motivo";
    const member = await interaction.guild.members.fetch(interaction.user.id);
    await activateAfk(member, interaction.guildId, interaction.user.id, reason);
    return interaction.reply({ embeds: [new EmbedBuilder().setColor(0x5865f2).setTitle("Estado AFK").setDescription(\`${interaction.user} ahora está AFK.\`)] });
  }`);

  const returnPattern = /if \(afkUsers\.has\(key\) && !isAfkCommand\) \{[\s\S]*?\n  \}/;
  if (!returnPattern.test(source)) throw new Error("No se encontró el manejador de regreso AFK");
  source = source.replace(returnPattern, `const afkState = afkUsers.get(key);
  if (afkState && !isAfkCommand) {
    afkUsers.delete(key);
    if (message.member) await message.member.setNickname(afkState.originalNickname ?? null, "Regreso del estado AFK").catch((error) => console.warn("No se pudo restaurar el apodo tras AFK:", error.message));
    const elapsed = prettyDuration(Date.now() - afkState.since).replace(/^hace\\s+/, "");
    await message.reply({ embeds: [new EmbedBuilder().setColor(0x57f287).setTitle("¡Bienvenido de vuelta!")
      .setDescription(\`${message.author} volvió después de estar AFK durante **\${elapsed}**.\`)] }).catch(() => {});
  }`);

  const prefixAfkPattern = /if \(normalized === "afk"\) \{[\s\S]*?\n  \}/;
  if (!prefixAfkPattern.test(source)) throw new Error("No se encontró el manejador de !afk");
  source = source.replace(prefixAfkPattern, `if (normalized === "afk") {
    const reason = args.join(" ").trim() || "Sin motivo";
    await activateAfk(message.member, message.guild.id, message.author.id, reason);
    return message.reply({ embeds: [new EmbedBuilder().setColor(0x5865f2).setTitle("Estado AFK").setDescription(\`${message.author} ahora está AFK.\`)] });
  }`);

  source = source.replace("function makeInfoEmbed(guild) {", `async function activateAfk(member, guildId, userId, reason) {
  const key = \`${"${guildId}:${userId}"}\`;
  const previous = afkUsers.get(key);
  const originalNickname = previous ? previous.originalNickname : (member?.nickname ?? null);
  afkUsers.set(key, { since: Date.now(), reason, originalNickname });
  if (!member) return;
  const displayName = member.displayName.replace(/^\\[afk\\]\\s*/i, "");
  await member.setNickname(\`[afk] \${displayName}\`.slice(0, 32), "Miembro activó AFK").catch((error) => console.warn("No se pudo cambiar el apodo AFK:", error.message));
}

function makeInfoEmbed(guild) {
  if (false) {`);
  // Remove the guard used only as a stable insertion point while retaining the original function.
  source = source.replace("function makeInfoEmbed(guild) {\n  if (false) {", "function makeInfoEmbed(guild) {");

  module._compile(source, filename);
};

// Preserve compatibility with any old AFK embeds that still use a live duration ticker.
const interactionPrototype = discord.ChatInputCommandInteraction?.prototype;
if (interactionPrototype?.reply && !interactionPrototype.__luckAfkTickerWrapped) {
  const originalReply = interactionPrototype.reply;
  interactionPrototype.reply = async function replyWithAfkTicker(options) {
    const response = await originalReply.call(this, options);
    if (this.commandName === "afk" && isAfkAnnouncement(options)) {
      const message = response?.embeds ? response : await this.fetchReply().catch(() => null);
      if (message) startAfkTicker(message, this.guildId, this.user.id, Date.now());
    }
    return response;
  };
  interactionPrototype.__luckAfkTickerWrapped = true;
}
const messagePrototype = discord.Message?.prototype;
if (messagePrototype?.reply && !messagePrototype.__luckAfkTickerWrapped) {
  const originalReply = messagePrototype.reply;
  messagePrototype.reply = async function replyWithAfkTicker(options) {
    const content = typeof options === "string" ? options : options?.content;
    const welcomeBack = typeof content === "string" && /Bienvenido de vuelta,\s*<@!?(.+?)>/i.exec(content);
    if (welcomeBack) stopAfkTimer(timerKey(this.guildId, welcomeBack[1]));
    const response = await originalReply.call(this, options);
    if (isAfkAnnouncement(options)) startAfkTicker(response, this.guildId, this.author.id, Date.now());
    return response;
  };
  messagePrototype.__luckAfkTickerWrapped = true;
}
