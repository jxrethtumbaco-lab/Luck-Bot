const { Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, PermissionFlagsBits } = require("discord.js");

// This preload adds giveaway interactions to the bot's existing Client without
// replacing its main command handler.
const originalLogin = Client.prototype.login;
Client.prototype.login = function patchedLogin(...args) {
  if (!this.__giveawayHandlerInstalled) {
    this.__giveawayHandlerInstalled = true;
    const activeGiveaways = new Map();
    const colors = { info: 0x5865f2, success: 0x57f287, error: 0xed4245 };

    const makeGiveawayEmbed = (giveaway, outcome = null) => {
      const endUnix = Math.floor(giveaway.endsAt / 1000);
      const roleLine = giveaway.requiredRoleId ? `<@&${giveaway.requiredRoleId}>` : "Todos pueden participar";
      let description = `🎁 **Premio:** ${giveaway.prize}\n` +
        `🏆 **Ganadores:** ${giveaway.winnerCount}\n` +
        `👤 **Organizador:** <@${giveaway.ownerId}>\n` +
        `🔒 **Requisito:** ${roleLine}\n` +
        `👥 **Participantes:** ${giveaway.entries.size}\n`;

      if (outcome?.winners?.length) {
        description += `\n🎉 Ganador${outcome.winners.length > 1 ? "es" : ""}: ${outcome.winners.map((id) => `<@${id}>`).join(", ")}`;
      } else if (outcome) {
        description += "\nNo hubo participantes elegibles; no se pudo elegir un ganador.";
      } else {
        description += `\n⏰ **Termina:** <t:${endUnix}:R>`;
      }

      return new EmbedBuilder()
        .setColor(outcome ? (outcome.winners?.length ? colors.success : colors.error) : colors.info)
        .setTitle(outcome ? "Sorteo finalizado" : "🎉 Sorteo")
        .setDescription(description)
        .setTimestamp();
    };

    const finalizeGiveaway = async (giveaway) => {
      if (giveaway.ended) return;
      giveaway.ended = true;
      clearTimeout(giveaway.timer);
      activeGiveaways.delete(giveaway.messageId);

      const entrants = [...giveaway.entries];
      // Recheck the required role at draw time; members may have lost it after entering.
      const eligible = [];
      for (const userId of entrants) {
        if (!giveaway.requiredRoleId) {
          eligible.push(userId);
          continue;
        }
        const member = await giveaway.guild.members.fetch(userId).catch(() => null);
        if (member?.roles.cache.has(giveaway.requiredRoleId)) eligible.push(userId);
      }

      const pool = [...eligible];
      const winners = [];
      while (pool.length && winners.length < giveaway.winnerCount) {
        const index = Math.floor(Math.random() * pool.length);
        winners.push(pool.splice(index, 1)[0]);
      }

      const message = await giveaway.channel.messages.fetch(giveaway.messageId).catch(() => null);
      if (!message) return;
      const button = new ButtonBuilder()
        .setCustomId(`giveaway:toggle:${giveaway.messageId}`)
        .setEmoji("🎉")
        .setLabel("Sorteo finalizado")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true);
      await message.edit({
        embeds: [makeGiveawayEmbed(giveaway, { winners })],
        components: [new ActionRowBuilder().addComponents(button)],
        allowedMentions: { users: winners, roles: [] }
      }).catch((error) => console.error("No se pudo actualizar el sorteo finalizado:", error));
    };

    this.on("interactionCreate", async (interaction) => {
      try {
        if (interaction.isChatInputCommand() && interaction.commandName === "sorteo") {
          if (!interaction.inGuild()) {
            return interaction.reply({ content: "Este comando solo funciona en un servidor.", ephemeral: true });
          }
          if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({ content: "Necesitas el permiso Gestionar servidor para crear sorteos.", ephemeral: true });
          }

          const winnerCount = interaction.options.getInteger("winners", true);
          const durationValue = interaction.options.getString("time", true);
          const prize = interaction.options.getString("premio", true).trim();
          const sponsor = interaction.options.getUser("owner");
          const requiredRole = interaction.options.getRole("rol_requerido");
          const durations = { "1m": 60_000, "1h": 3_600_000, "1d": 86_400_000, "1w": 604_800_000 };
          const durationMs = durations[durationValue];
          if (!durationMs || winnerCount < 1 || winnerCount > 10 || !prize) {
            return interaction.reply({ content: "Revisa la duración, el número de ganadores (1–10) y el premio.", ephemeral: true });
          }

          await interaction.deferReply();
          const giveaway = {
            guild: interaction.guild,
            channel: interaction.channel,
            messageId: null,
            ownerId: sponsor?.id || interaction.user.id,
            prize,
            winnerCount,
            requiredRoleId: requiredRole?.id || null,
            entries: new Set(),
            endsAt: Date.now() + durationMs,
            ended: false,
            timer: null
          };
          const joinButton = new ButtonBuilder()
            .setCustomId("giveaway:pending")
            .setEmoji("🎉")
            .setLabel("Participar")
            .setStyle(ButtonStyle.Success);
          const giveawayMessage = await interaction.editReply({
            embeds: [makeGiveawayEmbed(giveaway)],
            components: [new ActionRowBuilder().addComponents(joinButton)]
          });
          giveaway.messageId = giveawayMessage.id;
          // Bind custom ID to this message so clicks cannot alter another giveaway.
          joinButton.setCustomId(`giveaway:toggle:${giveaway.messageId}`);
          await giveawayMessage.edit({ components: [new ActionRowBuilder().addComponents(joinButton)] });
          activeGiveaways.set(giveaway.messageId, giveaway);
          giveaway.timer = setTimeout(() => {
            finalizeGiveaway(giveaway).catch((error) => console.error("Error al finalizar sorteo:", error));
          }, durationMs);
          return;
        }

        if (!interaction.isButton() || !interaction.customId.startsWith("giveaway:toggle:")) return;
        const messageId = interaction.customId.split(":")[2];
        const giveaway = activeGiveaways.get(messageId);
        if (!giveaway || giveaway.ended) {
          return interaction.reply({ content: "Este sorteo ya terminó o el bot se reinició después de crearlo.", ephemeral: true });
        }
        if (giveaway.requiredRoleId) {
          const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
          if (!member?.roles.cache.has(giveaway.requiredRoleId)) {
            return interaction.reply({ content: "No tienes el rol requerido para participar.", ephemeral: true });
          }
        }

        const joined = !giveaway.entries.has(interaction.user.id);
        if (joined) giveaway.entries.add(interaction.user.id);
        else giveaway.entries.delete(interaction.user.id);
        await interaction.reply({ content: joined ? "Ya estás participando en el sorteo 🎉" : "Saliste del sorteo.", ephemeral: true });
        await interaction.message.edit({ embeds: [makeGiveawayEmbed(giveaway)] }).catch((error) => console.error("No se pudo actualizar el contador de participantes:", error));
      } catch (error) {
        console.error("Error en interacción de sorteo:", error);
        if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
          await interaction.reply({ content: "No se pudo completar esa acción del sorteo.", ephemeral: true }).catch(() => {});
        }
      }
    });
  }
  return originalLogin.apply(this, args);
};
