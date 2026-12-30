// A server's name: also a command argument, so no leading dash. Server and browser both check it.
export const SERVER_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
