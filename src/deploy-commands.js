const { REST, Routes, ApplicationCommandOptionType, ChannelType, PermissionFlagsBits } = require("discord.js");
require("dotenv").config();

const targetOption = { name: "usuario", description: "Usuario al que se aplicará la acción", type: ApplicationCommandOptionType.User, required: true };
const reasonOption = { name: "razon", description: "Motivo de la acción", type: ApplicationCommandOptionType.String, required: false, max_length: 500 };
const textChannelOption = { name: "channel", description: "Canal de texto que quieres afectar", type: ApplicationCommandOptionType.Channel, required: false, channel_types: [ChannelType.GuildText] };
const commands = [
  { name: "ban", description: "Banea a un usuario del servidor", default_member_permissions: "4", options: [targetOption, reasonOption] },
  { name: "kick", description: "Expulsa a un usuario del servidor", default_member_permissions: "2", options: [targetOption, reasonOption] },
  { name: "lock", description: "Bloquea un canal", default_member_permissions: "16", options: [textChannelOption] },
  { name: "unlock", description: "Desbloquea un canal", default_member_permissions: "16", options: [textChannelOption] },
  { name: "purge", description: "Elimina mensajes del canal actual", default_member_permissions: "8192", options: [{ name: "amount", description: "Cantidad de mensajes (1-200)", type: ApplicationCommandOptionType.Integer, required: true, min_value: 1, max_value: 200 }] },
  { name: "serverinfo", description: "Muestra información del servidor" },
  { name: "cookiegame", description: "Sé el primero en pulsar la 🍪" },
  { name: "sorteo", description: "Crea un sorteo", options: [
    { name: "winners", description: "Cantidad de ganadores (1-10)", type: ApplicationCommandOptionType.Integer, required: true, min_value: 1, max_value: 10 },
    { name: "time", description: "Duración", type: ApplicationCommandOptionType.String, required: true, choices: [{ name: "1 minuto", value: "1m" }, { name: "1 hora", value: "1h" }, { name: "1 día", value: "1d" }] },
    { name: "premio", description: "Premio", type: ApplicationCommandOptionType.String, required: true, max_length: 200 },
    { name: "owner", description: "Quién entrega el premio", type: ApplicationCommandOptionType.User, required: false },
    { name: "rol_requerido", description: "Rol requerido para participar", type: ApplicationCommandOptionType.Role, required: false }
  ] },
  { name: "ticket", description: "Configura tickets y publica un panel de soporte", options: [
    { type: ApplicationCommandOptionType.Subcommand, name: "configurar", description: "Abre el panel privado de configuración" },
    { type: ApplicationCommandOptionType.Subcommand, name: "panel", description: "Publica el panel de tickets", options: [
      { name: "descripcion", description: "Descripción del panel", type: ApplicationCommandOptionType.String, required: false, max_length: 4000 },
      ...[1, 2, 3, 4].map((n) => ({ name: `boton${n}`, description: `Texto del botón ${n}`, type: ApplicationCommandOptionType.String, required: false, max_length: 80 }))
    ] }
  ] },
  { name: "afk", description: "Indica que estás ausente", options: [{ name: "motivo", description: "Motivo de tu ausencia", type: ApplicationCommandOptionType.String, required: false, max_length: 200 }] },
  { name: "autorole", description: "Configura los roles automáticos del servidor", default_member_permissions: String(PermissionFlagsBits.ManageRoles) },
  { name: "bienvenida", description: "Configura y activa mensajes de bienvenida", default_member_permissions: String(PermissionFlagsBits.ManageGuild), options: [{ name: "imagen", description: "Sube una imagen para la bienvenida (opcional)", type: ApplicationCommandOptionType.Attachment, required: false }] },
  { name: "quitar-bienvenida", description: "Desactiva y elimina la configuración de bienvenida", default_member_permissions: String(PermissionFlagsBits.ManageGuild) },
  { name: "userinfo", description: "Muestra la ficha de una persona del servidor", options: [
    { name: "usuario", description: "Usuario (si se omite, te muestra a ti)", type: ApplicationCommandOptionType.User, required: false },
    { name: "visibilidad", description: "Quién puede ver la ficha", type: ApplicationCommandOptionType.String, required: false, choices: [{ name: "Solo yo", value: "privado" }, { name: "En el canal", value: "canal" }] }
  ] },
  { name: "mute", description: "Silencia temporalmente a un miembro", default_member_permissions: "1099511627776", options: [targetOption, { name: "duracion", description: "Ejemplos: 20m, 40h, 5d (máximo 28d)", type: ApplicationCommandOptionType.String, required: true, min_length: 2, max_length: 12 }, reasonOption] },
  { name: "unmute", description: "Quita el silencio a un miembro", default_member_permissions: "1099511627776", options: [targetOption, reasonOption] }
];

(async () => {
  if (require.main !== module) return;
  const { DISCORD_TOKEN, DISCORD_CLIENT_ID } = process.env;
  if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID) {
    console.error("Configura DISCORD_TOKEN y DISCORD_CLIENT_ID.");
    process.exit(1);
  }
  try {
    const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);
    await rest.put(Routes.applicationCommands(DISCORD_CLIENT_ID), { body: commands });
    console.log("Comandos globales registrados correctamente. Discord puede tardar un tiempo en propagarlos.");
  } catch (error) {
    console.error("No se pudieron registrar los comandos:", error);
    process.exit(1);
  }
})();
