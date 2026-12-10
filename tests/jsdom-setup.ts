// jsdom has no matchMedia; Survey Creator reads it (the reduced-motion helper)
if (typeof window !== "undefined" && typeof (window as any).matchMedia !== "function") {
  (window as any).matchMedia = (query: string) => ({ matches: false, media: query, onchange: null, addListener() { }, removeListener() { },
    addEventListener() { }, removeEventListener() { }, dispatchEvent: () => false });
}
