#!/bin/sh
# Prepara node_modules para desplegar a Netlify desde macOS: añade los binarios de Linux x64 de sharp (la compilación local
# usa los de macOS y en la función de Netlify no existirían: «Could not load the sharp module using the linux-x64 runtime»).
# No modifica package.json ni el lockfile. Versiones = las de las dependencias opcionales de sharp instalado.
set -eu
cd "$(dirname "$0")/.."
SHARP=$(node -p "require('./node_modules/sharp/package.json').optionalDependencies['@img/sharp-linux-x64']")
VIPS=$(node -p "require('./node_modules/sharp/package.json').optionalDependencies['@img/sharp-libvips-linux-x64']")
npm install --no-save --force --no-audit --no-fund "@img/sharp-linux-x64@$SHARP" "@img/sharp-libvips-linux-x64@$VIPS"
ls node_modules/@img | tr '\n' ' '; echo
