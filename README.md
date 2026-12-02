# Luck Discord Bot

Bot de Discord con comandos moderadores.

## Comandos

- `/lock [canal]` y `!lock [canal]`
- `/unlock [canal]` y `!unlock [canal]`
- `/purge cantidad` y `!purge cantidad`
- `/serverinfo` y `!serverinfo`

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
- Administrador
