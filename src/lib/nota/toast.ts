export const toastEvent = "fud:toast";
export const toast = {
  success(message: string) {
    window.dispatchEvent(new CustomEvent(toastEvent, { detail: message }));
  },
};
