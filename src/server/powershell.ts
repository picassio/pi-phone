/** A PowerShell script as `-EncodedCommand` takes it: UTF-16LE, base64 (no quoting between Git Bash, cmd.exe and PowerShell). */
export const encodePowerShell = (script: string) => Buffer.from(script, "utf16le").toString("base64");
