// Persona shim: standard PDF plugin set.
//
// On some hosts the browser's internal PDF viewer never registers
// (observed with the amd64 image running under Rosetta 2 on Apple
// Silicon: navigator.plugins is empty and pdfViewerEnabled is
// false, while the same image on native x86-64 reports the standard
// five PDF plugins). An empty plugin list is a one-glance bot tell
// on every page, so when — and only when — the native list is
// empty, this script installs a faithful replica of the standard
// set exactly as stock Chrome reports it:
//
//   plugins:   PDF Viewer, Chrome PDF Viewer, Chromium PDF Viewer,
//              Microsoft Edge PDF Viewer, WebKit built-in PDF
//              (each: filename "internal-pdf-viewer", description
//              "Portable Document Format", mime types
//              application/pdf and text/pdf)
//   mimeTypes: application/pdf, text/pdf (enabledPlugin -> the
//              first plugin, as in stock Chrome)
//   pdfViewerEnabled: true
//
// The replica objects carry the real prototypes (PluginArray,
// MimeTypeArray, Plugin, MimeType), index and named properties,
// length, and working item()/namedItem()/refresh() members, so the
// common structural checks (instanceof, String(), iteration,
// enabledPlugin back-references) behave like the native objects.
// When the native plugin list is non-empty the shim does nothing.
(() => {
  "use strict";
  try {
    if (!navigator || navigator.plugins.length > 0) return;

    const PDF_TYPES = ["application/pdf", "text/pdf"];
    const PLUGIN_NAMES = [
      "PDF Viewer",
      "Chrome PDF Viewer",
      "Chromium PDF Viewer",
      "Microsoft Edge PDF Viewer",
      "WebKit built-in PDF",
    ];

    function makeMimeType(type, plugin) {
      const mime = Object.create(MimeType.prototype);
      Object.defineProperties(mime, {
        type: { value: type, enumerable: true },
        suffixes: { value: "pdf", enumerable: true },
        description: { value: "Portable Document Format", enumerable: true },
        enabledPlugin: { value: plugin, enumerable: true },
      });
      return mime;
    }

    function makePlugin(name) {
      const plugin = Object.create(Plugin.prototype);
      const mimes = PDF_TYPES.map((t) => makeMimeType(t, plugin));
      const props = {
        name: { value: name, enumerable: true },
        filename: { value: "internal-pdf-viewer", enumerable: true },
        description: { value: "Portable Document Format", enumerable: true },
        length: { value: mimes.length, enumerable: true },
        item: {
          value: function item(index) {
            return mimes[index] || null;
          },
        },
        namedItem: {
          value: function namedItem(type) {
            return mimes.find((m) => m.type === type) || null;
          },
        },
      };
      mimes.forEach((mime, i) => {
        props[i] = { value: mime, enumerable: true };
        props[mime.type] = { value: mime, enumerable: true };
      });
      Object.defineProperties(plugin, props);
      return plugin;
    }

    const plugins = PLUGIN_NAMES.map(makePlugin);
    const pluginArray = Object.create(PluginArray.prototype);
    {
      const props = {
        length: { value: plugins.length, enumerable: true },
        item: {
          value: function item(index) {
            return plugins[index] || null;
          },
        },
        namedItem: {
          value: function namedItem(name) {
            return plugins.find((p) => p.name === name) || null;
          },
        },
        refresh: { value: function refresh() {} },
      };
      plugins.forEach((plugin, i) => {
        props[i] = { value: plugin, enumerable: true };
        props[plugin.name] = { value: plugin, enumerable: true };
      });
      Object.defineProperties(pluginArray, props);
    }

    const mimeTypes = PDF_TYPES.map((t) => makeMimeType(t, plugins[0]));
    const mimeTypeArray = Object.create(MimeTypeArray.prototype);
    {
      const props = {
        length: { value: mimeTypes.length, enumerable: true },
        item: {
          value: function item(index) {
            return mimeTypes[index] || null;
          },
        },
        namedItem: {
          value: function namedItem(type) {
            return mimeTypes.find((m) => m.type === type) || null;
          },
        },
      };
      mimeTypes.forEach((mime, i) => {
        props[i] = { value: mime, enumerable: true };
        props[mime.type] = { value: mime, enumerable: true };
      });
      Object.defineProperties(mimeTypeArray, props);
    }

    Object.defineProperty(Navigator.prototype, "plugins", {
      get() {
        return pluginArray;
      },
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(Navigator.prototype, "mimeTypes", {
      get() {
        return mimeTypeArray;
      },
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(Navigator.prototype, "pdfViewerEnabled", {
      get() {
        return true;
      },
      enumerable: true,
      configurable: true,
    });
  } catch {
    // A shim failure must never break the page.
  }
})();

// Persona clamp: navigator.deviceMemory.
//
// The fingerprint engine derives deviceMemory from the profile
// seed and can yield values above 8 (observed: 16). Stock Chrome
// never reports more than 8 — the Device Memory API caps the
// value at 8 GiB — so a 16 is an instant tell. Clamp the native
// getter at 8, preserving the native value whenever it is already
// in range. This runs for every profile at document start (the
// shim ships in the image, so existing profiles pick it up on
// their next start; nothing is stored in profile data). See
// docs/adr/0017.
(() => {
  "use strict";
  try {
    const desc = Object.getOwnPropertyDescriptor(
      Navigator.prototype,
      "deviceMemory",
    );
    if (!desc || typeof desc.get !== "function") return;
    const nativeGet = desc.get;
    Object.defineProperty(Navigator.prototype, "deviceMemory", {
      get() {
        const value = nativeGet.call(this);
        return typeof value === "number" && value > 8 ? 8 : value;
      },
      enumerable: desc.enumerable,
      configurable: true,
    });
  } catch {
    // A shim failure must never break the page.
  }
})();
