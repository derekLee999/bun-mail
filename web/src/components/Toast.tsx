interface ToastProps {
  /** The message on screen, or `null` while no toast is showing. */
  message: string | null;
  onDismiss: () => void;
}

/**
 * The app's one status message, at the bottom of the window.
 *
 * The element is always in the DOM and stays a polite live region even while
 * it has no text. A screen reader only announces text that appears in a
 * region it was already watching, so mounting the region together with the
 * message would leave the message silent; the empty state is hidden by CSS
 * (`.toast.is-empty`) without leaving the accessibility tree.
 *
 * It also carries `data-modal-passthrough`, so a toast raised while a dialog
 * is open is still announced and still clickable.
 *
 * Dismissing early is a pointer convenience: the toast clears itself after a
 * few seconds, so it takes no place in the tab order.
 */
export default function Toast({ message, onDismiss }: ToastProps) {
  return (
    <div
      className={message ? "toast" : "toast is-empty"}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-modal-passthrough=""
      onClick={() => {
        if (message) onDismiss();
      }}
    >
      {message}
    </div>
  );
}
