'use strict';

const RELEASE_TAG = 'v0.0.1';
const DEFAULT_RELEASE_URL = 'https://github.com/Aditya1404Sal/wasmdroid/releases/download/v0.0.1/';

const RUNTIME = Object.freeze({
  identifier: 'android:wasm:lineage-24:arm64-v8a',
  name: 'Android 17 · Lightweight (Wasm, 2 GB)',
  version: '36',
  platform: 'android',
  backend: 'wasm',
  memoryMiB: 2048,
  supportedDeviceTypes: Object.freeze(['android:wasm:phone']),
});

const MODELS = Object.freeze([
  Object.freeze({
    identifier: 'android:wasm:phone',
    name: 'Android Phone (Wasm 1080p)',
    platform: 'android',
    backend: 'wasm',
    width: 1080,
    height: 1920,
    density: 480,
  }),
]);

const RELEASE_FILES = Object.freeze([
  Object.freeze({
    id: 'page',
    name: 'wasmdroid-page.zip',
    label: 'wasmdroid runtime & web shell',
    size: 15053275,
    sha256: '6daa8e78ab22555c44db313e0c12d55e1583e4ff0b9abcc0e6a0c3dc9d743460',
  }),
  Object.freeze({
    id: 'image',
    name: 'android-25b3694716302df8.erofs',
    label: 'LineageOS 24 (Android 17) system image',
    size: 983195648,
    sha256: '25b3694716302df89192b2b07dece3faf82a100e4ef8aae6566af6a4d2309847',
    key: 'distros/android-25b3694716302df8.erofs',
  }),
  Object.freeze({
    id: 'snapshot-home',
    name: 'set-1080-4cpus-home.kwsnap.gz',
    label: 'Pre-booted 1080p / 4 CPU / 2 GB snapshot',
    size: 289305143,
    sha256: 'eb1409b302f4ab9e2d26272f77e966f9b54f9d68add52155355760f7b57efd75',
    key: 'lineage/v6/1080/light/home.kwsnap.gz',
  }),
  Object.freeze({
    id: 'snapshot-data',
    name: 'set-1080-4cpus-data.kwsparse.gz',
    label: 'Pre-booted data disk (1080p / 4 CPU)',
    size: 6567882,
    sha256: 'e69b43ec7cd46cc08014bd95b0d4f56591ec884717bd6e17eaaccc54fcea2578',
    key: 'lineage/v6/1080/light/data.kwsparse.gz',
  }),
]);

const EIGHT_CPU_FILES = Object.freeze([
  Object.freeze({
    id: 'snapshot-home-8', name: 'set-1080-8cpus-home.kwsnap.gz',
    label: 'Pre-booted 1080p / 8 CPU / 2 GB snapshot', size: 292442655,
    sha256: 'dcd74a066264f91d79fea85b61b8146a2863d19ea3e0fbac7cee0bf8e3a325f0',
    key: 'lineage/v6/1080/light-8/home.kwsnap.gz',
  }),
  Object.freeze({
    id: 'snapshot-data-8', name: 'set-1080-8cpus-data.kwsparse.gz',
    label: 'Pre-booted data disk (1080p / 8 CPU)', size: 6520172,
    sha256: '06183d257cca7df524105eda36b74447dee0c4fe51e6cc1af076fcf001de94d9',
    key: 'lineage/v6/1080/light-8/data.kwsparse.gz',
  }),
]);

const LICENSES = Object.freeze([
  Object.freeze({
    id: 'wasmdroid (MIT) & unkernel (GPL-2.0-or-later)',
    text: [
      'Lightweight Android downloads official wasmdroid v0.0.1 runtime assets on demand into the plugin private directory.',
      '- wasmdroid (UI & local runner): MIT License — https://github.com/Aditya1404Sal/wasmdroid',
      '- unkernel (Linux 7.3 Wasm kernel, BusyBox, virglrenderer glue): GNU GPL v2 / GPL-2.0-or-later — https://github.com/Aditya1404Sal/unkernel',
      '- Guest Android image: LineageOS 24 (Android 17, mixed Apache-2.0 / GPL / LGPL), microG (Apache-2.0), bundled F-Droid apps.',
      'Full third-party notices and source offers: https://wasmdroid.dev/legal and https://wasmdroid.dev/licenses.md',
      'Limits: 2048 MB guest RAM (official default), arm64-v8a APKs only, public TCP and UDP internet only, no camera/GPS/Play Integrity/Vulkan.',
    ].join('\n'),
  }),
]);

function releaseBaseUrl() {
  const override = process.env.CINDY_WASMDROID_RELEASE || process.env.WASMDROID_RELEASE || DEFAULT_RELEASE_URL;
  return override.endsWith('/') ? override : override + '/';
}

module.exports = {
  RELEASE_TAG,
  DEFAULT_RELEASE_URL,
  RUNTIME,
  MODELS,
  RELEASE_FILES, EIGHT_CPU_FILES,
  LICENSES,
  releaseBaseUrl,
};
