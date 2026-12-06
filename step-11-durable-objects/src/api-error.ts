/** Maps Better Auth error codes to short strings for tool error reporting. */
export function apiErrorCode(error: unknown): string | undefined {
  if (error === null || error === undefined) return undefined;

  const message = String(error);

  // Common Better Auth error patterns
  if (message.includes("USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION")) {
    return "USER_ALREADY_MEMBER";
  }
  if (message.includes("USER_IS_NOT_A_MEMBER_OF_THIS_ORGANIZATION")) {
    return "USER_NOT_MEMBER";
  }
  if (message.includes("EMAIL_ALREADY_EXISTS")) {
    return "EMAIL_EXISTS";
  }
  if (message.includes("INVALID_EMAIL_FORMAT")) {
    return "INVALID_EMAIL";
  }
  if (message.includes("USER_NOT_FOUND")) {
    return "USER_NOT_FOUND";
  }
  if (message.includes("ORGANIZATION_NOT_FOUND")) {
    return "ORG_NOT_FOUND";
  }
  if (message.includes("FORBIDDEN") || message.includes("permission denied")) {
    return "FORBIDDEN";
  }
  if (message.includes("NOT_FOUND")) {
    return "NOT_FOUND";
  }
  if (message.includes("VALIDATION")) {
    return "VALIDATION";
  }

  return undefined;
}