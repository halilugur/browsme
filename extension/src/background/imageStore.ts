import type { ImageEntry } from "@browsme/shared";

const MAX_IMAGES = 30;

export class ImageStore {
  private images = new Map<string, ImageEntry>();
  private counter = 0;

  save(entry: Omit<ImageEntry, "id" | "createdAt">): ImageEntry {
    this.counter++;
    const id = `img_${this.counter}`;
    const full: ImageEntry = {
      ...entry,
      id,
      createdAt: Date.now()
    };
    this.images.set(id, full);

    while (this.images.size > MAX_IMAGES) {
      const oldestKey = this.images.keys().next().value;
      if (!oldestKey) break;
      this.images.delete(oldestKey);
    }

    return full;
  }

  get(id: string): ImageEntry | undefined {
    return this.images.get(id);
  }

  list(): Array<Omit<ImageEntry, "base64">> {
    return Array.from(this.images.values()).map(({ base64: _b, ...rest }) => rest);
  }

  clear(): void {
    this.images.clear();
  }
}
