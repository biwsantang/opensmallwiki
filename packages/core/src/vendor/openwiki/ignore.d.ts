export class OpenWikiIgnore {
  static load(root: string): Promise<OpenWikiIgnore>
  ignores(path: string, isDirectory?: boolean): boolean
}
