export interface AccountNameFields {
  displayName: string;
  senderName?: string | null;
  email: string;
}

/**
 * The From name recipients see. A sender name is optional, so an unset value
 * follows the account's display name (and finally the address local part).
 */
export function senderNameFor(account: AccountNameFields | null | undefined): string {
  if (!account) return "";
  return (
    account.senderName?.trim() ||
    account.displayName.trim() ||
    account.email.split("@")[0] ||
    account.email
  );
}