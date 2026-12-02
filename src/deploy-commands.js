const { REST, Routes, ApplicationCommandOptionType, ChannelType } = require("discord.js");
require("dotenv").config();

const targetOption = { name: "usuario", description: "Usuario al que se aplicará la acción", type: ApplicationCommandOptionType.User, required: true };
const reasonOption = { name: "razon", description: "Motivo de la acción", type: ApplicationCommandOptionType.String, required: false, max_length: 500 };
const textChannelOption = { name: "channel", description: "Canal de texto que quieres afectar", type: ApplicationCommandOptionType.Channel, required: false, channel_types: [ChannelType.GuildText] };

const ticketCommand = {
  name: "ticket", description: "Configura tickets y publica un panel de soporte",
  options: [
    { type: ApplicationCommandOptionType.Subcommand, name: "configurar", description: "Abre el panel privado de configuración" },
    { type: ApplicationCommandOptionType.Subcommand, name: "panel", description: "Publica el panel de tickets", options: [
      { name: "descripcion", description: "Descripción del panel", type: ApplicationCommandOptionType.String, required: false, max_length: 4000 },
      { name: "boton1", description: "Texto del primer botón", type: ApplicationCommandOptionType.String, required: false, max_length: 80 },
      { name: "boton2", description: "Texto del segundo botón", type: ApplicationCommandOptionType.String, required: false, max_length: 80 },
      { name: "boton3", description: "Texto del tercer botón", type: ApplicationCommandOptionType.String, required: false, max_length: 80 },
      { name: "boton4", description: "Texto del cuarto botón", type: ApplicationCommandOptionType.String, required: false, max_length: 80 }
    ] }
  ]
};

const commands = [
  { name: "ban", description: "Banea a un usuario del servidor", default_member_permissions: "4", options: [targetOption, reasonOption] },
  { name: "kick", description: "Expulsa a un usuario del servidor", default_member_permissions: "2", options: [targetOption, reasonOption] },
  { name: "lock", description: "Bloquea un canal", default_member_permissions: "16", options: [textChannelOption] },
  { name: "unlock", description: "Desbloquea un canal", default_member_permissions: "16", options: [textChannelOption] },
  { name: "purge", description: "Elimina mensajes del canal actual", default_member_permissions: "8192", options: [{ name: "amount", description: "Cantidad de mensajes (1-200)", type: ApplicationCommandOptionType.Integer, required: true, min_value: 1, max_value: 200 }] },
  { name: "serverinfo", description: "Muestra información del servidor" },
  { name: "autorole", description: "Configura la asignación automática de roles", default_member_permissions: "268435456" },
  { name: "afk", description: "Marca que estás ausente", options: [{ name: "motivo", description: "Motivo opcional", type: ApplicationCommandOptionType.String, required: false, max_length: 500 }] },
  { name: "cookiegame", description: "Sé el primero en pulsar la 🍪" },
  { name: "sorteo", description: "Crea un sorteo", options: [
    { name: "winners", description: "Cantidad de ganadores (1-10)", type: ApplicationCommandOptionType.Integer, required: true, min_value: 1, max_value: 10 },
    { name: "time", description: "Duración", type: ApplicationCommandOptionType.String, required: true, choices: [{ name: "1 minuto", value: "1m" }, { name: "1 hora", value: "1h" }, { name: "1 día", value: "1d" }] },
    { name: "premio", description: "Premio", type: ApplicationCommandOptionType.String, required: true, max_length: 200 },
    { name: "owner", description: "Quién entrega el premio", type: ApplicationCommandOptionType.User, required: false },
    { name: "rol_requerido", description: "Rol requerido para participar", type: ApplicationCommandOptionType.Role, required: false }
  ] },
  ticketCommand
];

(async () => {
  if (require.main !== module) return;
  const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;
  if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !DISCORD_GUILD_ID) {
    console.error("Configura DISCORD_TOKEN, DISCORD_CLIENT_ID y DISCORD_GUILD_ID.");
    process.exit(1);
  }
  try {
    const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);
    await rest.put(Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID), { body: commands });
    console.log("Comandos registrados correctamente.");
  } catch (error) {
    console.error("No se pudieron registrar los comandos:", error);
    process.exit(1);
  }
})();
