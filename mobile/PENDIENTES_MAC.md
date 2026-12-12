# Pendientes en el Mac (para probar iOS)

Estado al 2026-12-12. Lo escrito en `ios-lockscreen/` **no está compilado ni
probado**. Cuando el Mac esté encendido y a la mano, estos pasos desbloquean
las pruebas:

| # | Paso | Quién | Para qué |
|---|------|-------|----------|
| 1 | Activar **Inicio de sesión remoto**: Ajustes del Sistema → General → Compartir → Inicio de sesión remoto, y permitir el usuario | Tú, en el Mac | Permitir SSH por Tailscale |
| 2 | Autorizar la llave pública de Omarchy en `~/.ssh/authorized_keys` del Mac (permisos `700` en `~/.ssh` y `600` en el archivo) | Tú (copiar la llave desde Omarchy) | Entrar sin contraseña |
| 3 | Confirmar el **nombre de usuario** del Mac. Probé `gris96` y el Mac rechazó la conexión con `publickey`; eso puede ser usuario equivocado o llave no autorizada, y no lo distingo sin acceso | Tú | Configurar el acceso SSH |
| 4 | Instalar **Xcode** (si no está) y aceptar la licencia: `sudo xcodebuild -license accept` | Tú (la licencia pide sudo) | Compilar y simular |
| 5 | Instalar un **runtime de iOS** con simulador: Xcode → Ajustes → Plataformas | Tú | Tener un iPhone simulado |

Notas:
- El Mac aparece en Tailscale como `macbook-pro-de-benjamin-2` (100.123.27.65). Confirma que es el tuyo.
- La regla de `ufw` del TV en Omarchy (puerto 4747 desde la LAN) también es tuya: ver el informe de la rama `feat/pantalla-tv`.

Cuando esto esté listo, el siguiente paso es crear el proyecto de Xcode (ver
`ios-lockscreen/README.md`) y probar la Live Activity con el bloqueo activo.
