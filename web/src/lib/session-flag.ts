/**
 * Set next to the httpOnly session cookie, and readable by the page, so the static /find only asks
 * the server for the saved card when there is one. It grants nothing: the session cookie does.
 */
export const SESSION_FLAG = "twin_has_card";
