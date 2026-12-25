/**
 * Files made on Windows often end their lines with CR LF. The text editors work
 * with LF only, so saving what they hold would change every line of such a file
 * (and show all of it as changed in Git). Editors keep the text `asEdited` and
 * save it `asSaved`, with the line ends that the file has on disk.
 */
export const asEdited = (disk: string) => disk.replace(/\r\n?/g, '\n')
export const asSaved = (text: string, disk = '') => (disk.includes('\r\n') && !/(^|[^\r])\n/.test(disk) ? text.replace(/\n/g, '\r\n') : text)
