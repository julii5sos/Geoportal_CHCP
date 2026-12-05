# Seguridad

## Cómo reportar una vulnerabilidad

Si encuentra un problema de seguridad (por ejemplo, una credencial expuesta o una forma de modificar los datos publicados), no lo publique en un *issue*. Repórtelo de forma privada desde la pestaña **Security → Report a vulnerability** de este repositorio.

## Qué protege el proyecto

- La cuenta de servicio de Google Earth Engine (proyecto `geoportal-513817`) solo existe en el secreto `GEE_SERVICE_ACCOUNT_JSON` de GitHub Actions. Nunca se guarda en el código, en los datos ni en el sitio publicado; las pruebas verifican que el sitio estático no contenga `private_key`.
- El sitio de GitHub Pages es estático: no tiene servidor, base de datos ni formularios que guarden datos de las personas usuarias. Los polígonos y KML que se cargan se procesan en el navegador y no se envían a ningún servidor.
- Las fincas que aparecen en ejemplos están anonimizadas.
- Los flujos de trabajo declaran permisos mínimos (`permissions:`) y solo los ejecuta la persona responsable del repositorio.
