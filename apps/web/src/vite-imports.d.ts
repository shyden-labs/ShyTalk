/** A file imported as text by Vite's `?raw` suffix (https://vite.dev/guide/assets#importing-asset-as-string). */
declare module '*?raw' {
  const text: string;
  export default text;
}

/** A file Vite copies into the build as it is, imported as its address (https://vite.dev/guide/assets#explicit-url-imports). */
declare module '*?url' {
  const url: string;
  export default url;
}
