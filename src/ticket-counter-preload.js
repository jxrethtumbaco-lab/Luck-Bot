const { GuildChannelManager } = require("discord.js");
const fs = require("node:fs/promises");
const path = require("node:path");

const originalCreate = GuildChannelManager.prototype.create;
const dataDir = process.env.TICKET_DATA_DIR || process.cwd();
const queues = new Map();

async function getHighestExistingNumber(manager) {
  await manager.fetch().catch(() => null);
  let highest = 0;
  for (const channel of manager.cache.values()) {
    const match = channel.name?.match(/^(\d+)-ticket-/i);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest;
}

GuildChannelManager.prototype.create = function createWithPersistentTicketNumber(options) {
  if (!options?.name || !/^\d+-ticket-/i.test(options.name) || !/^Ticket de soporte\b/i.test(options.reason || "")) {
    return originalCreate.call(this, options);
  }
  const guildId = this.guild.id;
  const prior = queues.get(guildId) || Promise.resolve();
  const task = prior.catch(() => {}).then(async () => {
    const file = path.join(dataDir, `ticket-sequence-${guildId}.json`);
    let lastNumber = 0;
    try {
      const saved = JSON.parse(await fs.readFile(file, "utf8"));
      if (Number.isSafeInteger(saved.lastNumber) && saved.lastNumber > 0) lastNumber = saved.lastNumber;
    } catch (error) {
      if (error.code !== "ENOENT") console.error(`[tickets] No se pudo leer secuencia ${guildId}:`, error);
    }

    const requestedNumber = Number(options.name.match(/^(\d+)-ticket-/i)?.[1]) || 1;
    const existingHighest = await getHighestExistingNumber(this);
    const nextNumber = Math.max(lastNumber, requestedNumber - 1, existingHighest) + 1;
    if (nextNumber > 100000) throw new Error("Se alcanzó el límite de 100000 tickets.");

    // Reserve the number before creating the channel so deletion or a restart never reuses it.
    await fs.mkdir(dataDir, { recursive: true });
    const tempFile = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tempFile, JSON.stringify({ lastNumber: nextNumber }), "utf8");
    await fs.rename(tempFile, file);

    const newOptions = {
      ...options,
      name: options.name.replace(/^\d+(?=-ticket-)/i, String(nextNumber)),
      topic: typeof options.topic === "string" ? options.topic.replace(/Ticket \d+/, `Ticket ${nextNumber}`) : options.topic,
      reason: typeof options.reason === "string" ? options.reason.replace(/soporte \d+/i, `soporte ${nextNumber}`) : options.reason
    };
    return originalCreate.call(this, newOptions);
  });
  queues.set(guildId, task);
  return task.finally(() => {
    if (queues.get(guildId) === task) queues.delete(guildId);
  });
};
