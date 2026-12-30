import TipTapLink from "@tiptap/extension-link";

export const Link = TipTapLink.extend({
  addKeyboardShortcuts() {
    return {
      "Mod-k": () => {
        window.dispatchEvent(new Event("edit-link"));
        return true;
      },
    };
  },
// A click opens the link in the browser (the main process hands window.open to the system browser)
}).configure({ openOnClick: true });
