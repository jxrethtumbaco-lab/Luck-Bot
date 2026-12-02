// Fix AFK duration display and keep the original AFK announcement updated once per second.
const discord = require("discord.js");
const fs = require("node:fs");
const path = require("node:path");

const activeAfkTimers = new Map();
const DURATION_PATTERN = /\nhace \d+ (?:segundo(?:s)?|minuto(?:s)?|hora(?:s)?|días?|mes(?:es)?)\.?$/i;

function formatAfkDuration(elapsedMilliseconds) {
  // The initial response is 1 second; then it advances 1, 2, 3... in real time.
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

function timerKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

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
    if (!embed?.description || !DURATION_PATTERN.test(embed.description)) {
      stopAfkTimer(key);
      return;
    }

    const description = embed.description.replace(DURATION_PATTERN, `\n${formatAfkDuration(Date.now() - startedAt)}`);
    try {
      await message.edit({ embeds: [discord.EmbedBuilder.from(embed).setDescription(description)] });
    } catch (error) {
      // Stop when the announcement no longer exists or Discord won't allow editing it.
      stopAfkTimer(key);
    }
  }, 1_000);
  timer.unref?.();
  activeAfkTimers.set(key, timer);
}

function isAfkAnnouncement(options) {
  const embed = options?.embeds?.[0];
  return typeof embed?.description === "string"
    && /<@!?\d+> está AFK\n/i.test(embed.description)
    && DURATION_PATTERN.test(embed.description);
}

// The current command module creates one-time AFK embeds. Patch its formatter so
// the initial value is 1 second and uses the requested 60/60/24/31 thresholds.
const originalJsLoader = require.extensions[".js"];
require.extensions[".js"] = function loadWithCorrectAfkDuration(module, filename) {
  if (path.basename(filename) !== "command-enhancements-preload.js") {
    return originalJsLoader(module, filename);
  }

  let source = fs.readFileSync(filename, "utf8");
  const functionPattern = /function prettyDuration\(milliseconds\) \{[\s\S]*?\n\}/;
  if (!functionPattern.test(source)) throw new Error("No se encontró prettyDuration en command-enhancements-preload.js");
  source = source.replace(functionPattern, `function prettyDuration(milliseconds) {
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
  module._compile(source, filename);
};

// Slash-command AFK status reply: fetch its message and edit its embed every second.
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

// Prefix-command AFK status reply: wrap Message#reply, and stop ticking when
// the existing welcome-back response is sent after the member speaks again.
const messagePrototype = discord.Message?.prototype;
if (messagePrototype?.reply && !messagePrototype.__luckAfkTickerWrapped) {
  const originalReply = messagePrototype.reply;
  messagePrototype.reply = async function replyWithAfkTicker(options) {
    const content = typeof options === "string" ? options : options?.content;
    const welcomeBack = typeof content === "string" && /Bienvenido de vuelta,\s*<@!?(\d+)>/i.exec(content);
    if (welcomeBack) stopAfkTimer(timerKey(this.guildId, welcomeBack[1]));

    const response = await originalReply.call(this, options);
    if (isAfkAnnouncement(options)) {
      startAfkTicker(response, this.guildId, this.author.id, Date.now());
    }
    return response;
  };
  messagePrototype.__luckAfkTickerWrapped = true;
}
