// Apply reliable welcome-panel status persistence and modal fixes before the welcome
// feature module is loaded. Keeps the existing feature file intact.
const fs = require("node:fs");
const path = require("node:path");
const originalJsLoader = require.extensions[".js"];

require.extensions[".js"] = function loadWelcomeWithToggle(module, filename) {
  if (path.basename(filename) !== "welcome-serverinfo-patch-preload.js") {
    return originalJsLoader(module, filename);
  }

  let source = fs.readFileSync(filename, "utf8");
  const replaceOnce = (before, after, description) => {
    if (!source.includes(before)) throw new Error(`No se pudo aplicar parche bienvenida: ${description}`);
    source = source.replace(before, after);
  };

  // Keep the configuration and activation status when users reopen /bienvenida.
  replaceOnce("function panelRows() {", "function panelRows(state) {", "panelRows(state)");
  replaceOnce('new ButtonBuilder().setCustomId("welcome:save").setLabel("Guardar y activar").setStyle(ButtonStyle.Success)',
    'new ButtonBuilder().setCustomId("welcome:save").setLabel(state.enabled ? "📛 Desactivar" : "✅ Activar").setStyle(state.enabled ? ButtonStyle.Danger : ButtonStyle.Success)',
    "toggle button");
  source = source.replaceAll("components: panelRows()", "components: panelRows(state)");

  // Initial panel state must preserve all stored settings and whether welcome is active.
  replaceOnce("roleId: previous.roleId || null,\n      panelMessage: null",
    "roleId: previous.roleId || null,\n      enabled: Boolean(previous.enabled),\n      panelMessage: null",
    "stored panel status");
  replaceOnce("roleId: initial.roleId || null\n        };",
    "roleId: initial.roleId || null,\n          enabled: Boolean(initial.enabled),\n          panelMessage: null\n        };",
    "interaction panel state");

  // Replace save-only behavior with a toggle that keeps the saved configuration on disable.
  const saveBlock = `        } else if (click.customId === "welcome:save") {
          if (!state.channelId) return click.reply({ content: "Selecciona un canal o pulsa «Usar canal actual» antes de guardar.", ephemeral: true });
          if (!validColor(state.color)) return click.reply({ content: "El color debe tener formato #RRGGBB, por ejemplo #FF0000.", ephemeral: true });
          const cleanConfig = { channelId: state.channelId, title: state.title, message: state.message, color: state.color, imageUrl: state.imageUrl, imageMode: state.imageMode, roleId: state.roleId };
          welcomeConfigs[interaction.guildId] = cleanConfig;
          saveWelcomeConfigs();
          return click.update({ embeds: [panelEmbed(state).setFooter({ text: "Bienvenida guardada y activada para los nuevos miembros." })], components: panelRows(state) });`;
  const toggleBlock = `        } else if (click.customId === "welcome:save") {
          if (!state.enabled) {
            if (!state.channelId) return click.reply({ content: "Selecciona un canal o pulsa «Usar canal actual» antes de activar.", ephemeral: true });
            if (!validColor(state.color)) return click.reply({ content: "El color debe tener formato #RRGGBB, por ejemplo #FF0000.", ephemeral: true });
            state.enabled = true;
          } else {
            state.enabled = false;
          }
          welcomeConfigs[interaction.guildId] = {
            channelId: state.channelId, title: state.title, message: state.message,
            color: state.color, imageUrl: state.imageUrl, imageMode: state.imageMode,
            roleId: state.roleId, enabled: state.enabled
          };
          saveWelcomeConfigs();
          return click.update({ embeds: [panelEmbed(state).setFooter({ text: state.enabled ? "Bienvenida activada para los nuevos miembros." : "Bienvenida desactivada; la configuración se conservó." })], components: panelRows(state) });`;
  replaceOnce(saveBlock, toggleBlock, "activation toggle save handler");

  // Do not call TextInputBuilder#setValue with an empty string; Discord rejects it.
  replaceOnce('.setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500).setValue((state.imageUrl || "").slice(0, 500));',
    '.setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500);\n  if (state.imageUrl) image.setValue(state.imageUrl.slice(0, 500));',
    "optional image modal input");

  // Ensure the member-join handler only sends while enabled; an absent field is
  // treated as active for compatibility with existing saved welcome configs.
  replaceOnce('const config = welcomeConfigs[member.guild.id];\n      if (!config?.channelId) return;',
    'const config = welcomeConfigs[member.guild.id];\n      if (!config?.channelId || config.enabled === false) return;',
    "disable welcome event");

  module._compile(source, filename);
};
