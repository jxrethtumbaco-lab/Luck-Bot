// Add /quitar-bienvenida to disable and remove a server's welcome configuration.
const fs = require("node:fs");
const path = require("node:path");
const discord = require("discord.js");
const { PermissionFlagsBits, REST } = discord;
const configFile = path.join(process.cwd(), "welcome-config.json");

function readConfigs() {
  try { return JSON.parse(fs.readFileSync(configFile, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}
function writeConfigs(configs) {
  fs.writeFileSync(configFile, `${JSON.stringify(configs, null, 2)}\n`);
}

// Register the slash command without disturbing the existing deployment list.
if (REST?.prototype?.put && !REST.prototype.__welcomeRemovalRegistered) {
  const originalPut = REST.prototype.put;
  REST.prototype.put = function putWithWelcomeRemoval(route, options = {}) {
    if (typeof route === "string" && /\/applications\/[^/]+\/guilds\/[^/]+\/commands$/.test(route)) {
      const body = Array.isArray(options.body) ? [...options.body] : [];
      if (!body.some((command) => command.name === "quitar-bienvenida")) {
        body.push({
          name: "quitar-bienvenida",
          description: "Desactiva y elimina la configuración de bienvenida del servidor",
          default_member_permissions: String(PermissionFlagsBits.ManageGuild)
        });
      }
      options = { ...options, body };
    }
    return originalPut.call(this, route, options);
  };
  REST.prototype.__welcomeRemovalRegistered = true;
}

const originalOn = discord.Client.prototype.on;
discord.Client.prototype.on = function onWithWelcomeRemoval(event, listener) {
  const result = originalOn.call(this, event, listener);
  if (event === "interactionCreate" && !this.__welcomeRemovalHandlerAdded) {
    this.__welcomeRemovalHandlerAdded = true;
    originalOn.call(this, "interactionCreate", async (interaction) => {
      if (!interaction.isChatInputCommand?.() || interaction.commandName !== "quitar-bienvenida") return;
      if (!interaction.inGuild()) {
        return interaction.reply({ content: "Este comando solo funciona dentro de un servidor.", ephemeral: true });
      }
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.reply({ content: "Necesitas el permiso Gestionar servidor para quitar la bienvenida.", ephemeral: true });
      }
      try {
        const configs = readConfigs();
        if (!configs[interaction.guildId]) {
          return interaction.reply({ content: "Este servidor no tiene una bienvenida configurada.", ephemeral: true });
        }
        delete configs[interaction.guildId];
        writeConfigs(configs);
        return interaction.reply({ content: "✅ Bienvenida eliminada. El bot ya no enviará mensajes de bienvenida en este servidor.", ephemeral: true });
      } catch (error) {
        console.error("No se pudo eliminar la bienvenida:", error);
        return interaction.reply({ content: "No se pudo quitar la bienvenida. Revisa los permisos de escritura del archivo de configuración.", ephemeral: true });
      }
    });
  }
  return result;
};
