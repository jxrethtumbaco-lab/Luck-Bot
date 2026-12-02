const { Client, EmbedBuilder, PermissionFlagsBits, REST } = require("discord.js");

const originalLogin = Client.prototype.login;
const originalPut = REST.prototype.put;
const MODERATE_MEMBERS_PERMISSION = "1099511627776";
const MUTE_COMMAND = {
  name: "mute",
  description: "Silencia temporalmente a un miembro del servidor",
  default_member_permissions: MODERATE_MEMBERS_PERMISSION,
  options: [
    { name: "usuario", description: "Miembro que quieres silenciar", type: 6, required: true },
    { name: "duracion", description: "Ejemplos: 20m, 40h, 5d, 2w (máximo 28d)", type: 3, required: true, min_length: 2, max_length: 12 },
    { name: "razon", description: "Motivo del silencio", type: 3, required: false, max_length: 500 }
  ]
};
const UNMUTE_COMMAND = {
  name: "unmute",
  description: "Quita el silencio a un miembro del servidor",
  default_member_permissions: MODERATE_MEMBERS_PERMISSION,
  options: [
    { name: "usuario", description: "Miembro al que quieres quitar el silencio", type: 6, required: true },
    { name: "razon", description: "Motivo para quitar el silencio", type: 3, required: false, max_length: 500 }
  ]
};

// Register both moderation commands when `npm run deploy` replaces guild commands.
REST.prototype.put = function putWithMuteCommands(route, options) {
  const body = options?.body;
  if (Array.isArray(body) && body.some((command) => command.name === "ticket")) {
    const commands = body.filter((command) => !["mute", "unmute"].includes(command.name));
    return originalPut.call(this, route, { ...options, body: [...commands, MUTE_COMMAND, UNMUTE_COMMAND] });
  }
  return originalPut.call(this, route, options);
};

function parseDuration(input) {
  const match = String(input).trim().toLowerCase().match(/^(\d+)(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|mo|month|months|mes|meses)$/);
  if (!match) throw new Error("Duración inválida. Usa un formato como 20m, 40h, 5d o 2w.");
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error("La duración debe ser un número entero mayor que cero.");
  const unit = match[2];
  const multiplier = /^(m|min|mins|minute|minutes)$/.test(unit) ? 60_000
    : /^(h|hr|hrs|hour|hours)$/.test(unit) ? 3_600_000
      : /^(d|day|days)$/.test(unit) ? 86_400_000
        : /^(w|week|weeks)$/.test(unit) ? 7 * 86_400_000
          : 30 * 86_400_000;
  const durationMs = amount * multiplier;
  if (!Number.isSafeInteger(durationMs) || durationMs > 28 * 86_400_000) {
    throw new Error("Discord permite silenciar como máximo 28 días. Reduce la duración (por ejemplo, 4w).");
  }
  return durationMs;
}

async function getRepliedMember(message) {
  if (!message.reference?.messageId) return null;
  const referenced = await message.fetchReference().catch(() => null);
  if (!referenced || referenced.author.bot) return null;
  return message.guild.members.fetch(referenced.author.id).catch(() => null);
}

async function getPrefixTarget(message, args) {
  const mention = message.mentions.members.first();
  if (mention) return mention;
  const id = args.find((part) => /^\d{17,20}$/.test(part));
  if (id) return message.guild.members.fetch(id).catch(() => null);
  return getRepliedMember(message);
}

function resultEmbed(title, description, color = 0xed4245) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp();
}

async function applyMute(member, durationMs, reason) {
  if (!member.moderatable) throw new Error("No puedo moderar a ese miembro. Revisa la jerarquía de roles y que el bot tenga Moderar miembros.");
  await member.timeout(durationMs, reason);
}

async function applyUnmute(member, reason) {
  if (!member.communicationDisabledUntilTimestamp) throw new Error("Ese miembro no está silenciado.");
  if (!member.moderatable) throw new Error("No puedo moderar a ese miembro. Revisa la jerarquía de roles y que el bot tenga Moderar miembros.");
  await member.timeout(null, reason);
}

Client.prototype.login = function muteLogin(...args) {
  if (!this.__muteHandlerInstalled) {
    this.__muteHandlerInstalled = true;

    this.on("interactionCreate", async (interaction) => {
      if (!interaction.isChatInputCommand() || !["mute", "unmute"].includes(interaction.commandName)) return;
      try {
        if (!interaction.inGuild()) return interaction.reply({ content: "Este comando solo funciona dentro de un servidor.", ephemeral: true });
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
          return interaction.reply({ content: "Necesitas el permiso Moderar miembros para usar este comando.", ephemeral: true });
        }
        const user = interaction.options.getUser("usuario", true);
        if (user.id === interaction.user.id) return interaction.reply({ content: "No puedes aplicar esta acción sobre ti mismo.", ephemeral: true });
        if (user.bot) return interaction.reply({ content: "Este comando es para miembros, no para bots.", ephemeral: true });
        const reason = interaction.options.getString("razon")?.trim() || `${interaction.commandName === "mute" ? "Silenciado" : "Silencio quitado"} por ${interaction.user.tag}`;
        await interaction.deferReply({ ephemeral: true });
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.editReply({ content: "Ese usuario no pertenece a este servidor." });

        if (interaction.commandName === "mute") {
          const durationMs = parseDuration(interaction.options.getString("duracion", true));
          await applyMute(member, durationMs, reason);
          const until = Math.floor((Date.now() + durationMs) / 1000);
          const embed = resultEmbed("Miembro silenciado", `${user} fue silenciado por ${interaction.user}.`)
            .addFields({ name: "Duración", value: `<t:${until}:R>`, inline: true }, { name: "Motivo", value: reason.slice(0, 1000), inline: false });
          return interaction.editReply({ embeds: [embed] });
        }

        await applyUnmute(member, reason);
        return interaction.editReply({ embeds: [resultEmbed("Silencio quitado", `Se quitó el silencio de ${user}.\n**Motivo:** ${reason}`, 0x57f287)] });
      } catch (error) {
        console.error(`[${interaction.commandName}] command error:`, error);
        const content = error.message || "No se pudo completar la acción de moderación.";
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content }).catch(() => {});
        else await interaction.reply({ content, ephemeral: true }).catch(() => {});
      }
    });

    this.on("messageCreate", async (message) => {
      if (!message.guild || message.author.bot) return;
      const prefix = process.env.BOT_PREFIX || "!";
      const [raw, ...args] = message.content.trim().split(/\s+/);
      if (!raw?.toLowerCase().startsWith(prefix)) return;
      const command = raw.slice(prefix.length).toLowerCase();
      if (command !== "mute" && command !== "unmute") return;

      try {
        if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
          return message.reply({ embeds: [resultEmbed("Permiso denegado", "Necesitas el permiso Moderar miembros para usar este comando.")] });
        }
        const member = await getPrefixTarget(message, args);
        if (!member) {
          const usage = command === "mute"
            ? `Responde al mensaje del miembro y usa \`${prefix}mute <duración> [motivo]\` (por ejemplo: \`${prefix}mute 20m spam\`).`
            : `Responde al mensaje del miembro o menciónalo y usa \`${prefix}unmute [motivo]\` (por ejemplo: \`${prefix}unmute\` o \`${prefix}unmute @miembro\`).`;
          return message.reply({ embeds: [resultEmbed("Miembro requerido", usage)] });
        }
        if (member.id === message.author.id) return message.reply({ embeds: [resultEmbed("Acción no permitida", "No puedes aplicar esta acción sobre ti mismo.")] });
        if (member.user.bot) return message.reply({ embeds: [resultEmbed("Acción no permitida", "Este comando es para miembros, no para bots.")] });

        if (command === "mute") {
          const durationInput = args.find((part) => /^(\d+)(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|mo|month|months|mes|meses)$/i.test(part));
          if (!durationInput) return message.reply({ embeds: [resultEmbed("Duración requerida", `Usa \`${prefix}mute <duración> [motivo]\`, por ejemplo \`${prefix}mute 20m spam\`. Duración máxima: 28 días.`)] });
          const durationMs = parseDuration(durationInput);
          const reason = args.filter((part) => part !== durationInput).join(" ").trim() || `Silenciado por ${message.author.tag}`;
          await applyMute(member, durationMs, reason);
          const until = Math.floor((Date.now() + durationMs) / 1000);
          return message.reply({ embeds: [resultEmbed("Miembro silenciado", `${member} fue silenciado por ${message.author}.\n**Duración:** <t:${until}:R>\n**Motivo:** ${reason}`, 0xed4245)] });
        }

        const reason = args.filter((part) => !/^<@!?\d+>$/.test(part) && !/^\d{17,20}$/.test(part)).join(" ").trim() || `Silencio quitado por ${message.author.tag}`;
        await applyUnmute(member, reason);
        return message.reply({ embeds: [resultEmbed("Silencio quitado", `Se quitó el silencio de ${member} por ${message.author}.\n**Motivo:** ${reason}`, 0x57f287)] });
      } catch (error) {
        console.error(`[${command}] prefix command error:`, error);
        await message.reply({ embeds: [resultEmbed("No se pudo completar la acción", error.message || "Error inesperado.")] }).catch(() => {});
      }
    });
  }
  return originalLogin.apply(this, args);
};
