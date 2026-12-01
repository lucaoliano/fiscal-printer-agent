import { cp, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { PublisherGitHub } from '@electron-forge/publisher-github';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

/**
 * Moduli lasciati fuori dal bundle di Vite (vedi `vite.main.config.mts`) e caricati a runtime:
 * il plugin Vite non include `node_modules` nel pacchetto, quindi vanno copiati con le loro dipendenze.
 */
const RUNTIME_EXTERNALS = ['serialport'];

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** Cartella di un modulo: prima tra i `node_modules` annidati del chiamante, poi in quelli del progetto. */
async function locate(
  name: string,
  parentDir: string | null,
): Promise<string | null> {
  for (const base of [
    parentDir && path.join(parentDir, 'node_modules'),
    path.resolve('node_modules'),
  ]) {
    if (!base) continue;
    const dir = path.join(base, name);
    if (await exists(path.join(dir, 'package.json'))) return dir;
  }
  return null;
}

async function collectDependencies(
  names: string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const visit = async (
    name: string,
    parentDir: string | null,
    optional: boolean,
  ) => {
    const dir = await locate(name, parentDir);
    if (!dir) {
      if (optional) return;
      throw new Error(
        `Dipendenza non trovata per il pacchetto: ${name}. Esegui npm install.`,
      );
    }
    if (found.has(dir)) return;
    found.set(dir, name);
    const pkg = JSON.parse(
      await readFile(path.join(dir, 'package.json'), 'utf8'),
    );
    for (const dep of Object.keys(pkg.dependencies ?? {}))
      await visit(dep, dir, false);
    for (const dep of Object.keys(pkg.optionalDependencies ?? {}))
      await visit(dep, dir, true);
  };
  for (const name of names) await visit(name, null, false);
  return found;
}

/**
 * Firma opzionale: attiva solo se i segreti sono presenti (vedi README, «Firma del codice»).
 * Senza segreti il pacchetto si produce lo stesso, non firmato.
 */
const macSigning =
  process.env.APPLE_ID &&
  process.env.APPLE_APP_SPECIFIC_PASSWORD &&
  process.env.APPLE_TEAM_ID
    ? {
        osxSign: {},
        osxNotarize: {
          appleId: process.env.APPLE_ID,
          appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
          teamId: process.env.APPLE_TEAM_ID,
        },
      }
    : {};

/** Windows: certificato in un file .pfx (percorso e password nei segreti). */
const windowsSigning =
  process.env.WINDOWS_CERTIFICATE_FILE &&
  process.env.WINDOWS_CERTIFICATE_PASSWORD
    ? {
        certificateFile: process.env.WINDOWS_CERTIFICATE_FILE,
        certificatePassword: process.env.WINDOWS_CERTIFICATE_PASSWORD,
      }
    : {};

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    // Senza estensione: il packager sceglie icon.ico su Windows (sorgente: assets/icon.svg).
    icon: 'assets/icon',
    ...macSigning,
  },
  // I moduli nativi che usiamo (serialport) portano binari precompilati N-API: non si ricompilano.
  rebuildConfig: { onlyModules: [] },
  hooks: {
    packageAfterCopy: async (
      _config,
      buildPath,
      _electronVersion,
      platform,
    ) => {
      const modules = await collectDependencies(RUNTIME_EXTERNALS);
      for (const [dir, name] of modules) {
        await cp(dir, path.join(buildPath, 'node_modules', name), {
          recursive: true,
          // dei binari precompilati si tiene solo la piattaforma di destinazione
          filter: (src) => {
            const rel = path.relative(dir, src).split(path.sep);
            return !(
              rel[0] === 'prebuilds' &&
              rel[1] !== undefined &&
              !rel[1].startsWith(`${platform}-`)
            );
          },
        });
      }
    },
  },
  makers: [
    new MakerSquirrel({ setupIcon: 'assets/icon.ico', ...windowsSigning }),
    new MakerZIP({}, ['darwin']),
    new MakerRpm({}),
    new MakerDeb({}),
  ],
  publishers: [
    // Le release si pubblicano dal workflow `release.yml` (token GITHUB_TOKEN); i tag con «-» sono prerelease.
    // Bozza (draft): il publisher riusa la stessa bozza per il secondo sistema operativo; l'ultimo job del workflow la pubblica.
    new PublisherGitHub({
      repository: { owner: 'lucaoliano', name: 'fiscal-printer-agent' },
      draft: true,
      prerelease: /-/.test(process.env.GITHUB_REF_NAME ?? ''),
      generateReleaseNotes: true,
    }),
  ],
  plugins: [
    // I file .node vanno fuori dall'asar, altrimenti il sistema non può caricarli.
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mts',
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
