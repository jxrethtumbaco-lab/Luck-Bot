# Luck Discord Bot

Bot de Discord con comandos moderadores y herramientas de servidor.

## Comandos

- `/lock [canal]` y `!lock [canal]`
- `/unlock [canal]` y `!unlock [canal]`
- `/purge cantidad` y `!purge cantidad`
- `/serverinfo` y `!server` / `!serverinfo`
- `/autorole`: panel para asignar automáticamente un rol
- `/afk [motivo]` y `!afk [motivo]`

## Autorole

`/autorole` abre un panel privado. Selecciona primero el rol y después uno de estos destinos:

- Miembros nuevos
- Bots nuevos
- Todos los miembros

Pulsa **✅ Encender** para activar la función o **🛑 Apagar** para desactivarla. Cuando se activa para todos los miembros, el bot aplica el rol a quienes todavía no lo tienen.

## Variables necesarias

```env
DISCORD_TOKEN=tu_token
DISCORD_CLIENT_ID=id_de_tu_aplicacion
DISCORD_GUILD_ID=id_de_tu_servidor
BOT_PREFIX=!
```

## Instalación

```bash
npm install
npm run deploy
npm start
```

## Permisos necesarios

- Ver canales
- Enviar mensajes
- Leer historial
- Gestionar canales
- Gestionar mensajes
- Gestionar roles
- Administrador
