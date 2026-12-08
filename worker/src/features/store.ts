import { mkdir, chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkedDirectory } from "../runner/config";
import { privateJson, readPrivate } from "../harnesses/store";
export const featureConsumers = ["images", "voice", "github"] as const;
export type FeatureConsumer = (typeof featureConsumers)[number];
export class FeatureConnectionError extends Error {}
export class FeatureStore {
  private directory: string;
  constructor(root: string) {
    this.directory = join(root, "credentials/features");
  }
  private path(consumer: FeatureConsumer) {
    if (!featureConsumers.includes(consumer))
      throw new Error("Unknown feature connection");
    return join(this.directory, `${consumer}.json`);
  }
  async key(consumer: FeatureConsumer): Promise<string> {
    try {
      await checkedDirectory(this.directory);
      const value = JSON.parse(await readPrivate(this.path(consumer)));
      if (typeof value.apiKey !== "string" || !value.apiKey) throw new Error();
      return value.apiKey;
    } catch {
      throw new FeatureConnectionError(
        `Connect ${consumer} in Feature connections on this machine.`,
      );
    }
  }
  async status(consumer: FeatureConsumer) {
    const authenticated = await this.key(consumer).then(
      () => true,
      () => false,
    );
    return { authenticated, models: [] };
  }
  async save(consumer: FeatureConsumer, apiKey: string) {
    if (!apiKey || apiKey.length > 4096 || /\s/.test(apiKey))
      throw new Error("Invalid feature key");
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await checkedDirectory(this.directory);
    await chmod(this.directory, 0o700);
    await privateJson(this.path(consumer), { apiKey });
    return this.status(consumer);
  }
  async disconnect(consumer: FeatureConsumer) {
    await rm(this.path(consumer), { force: true });
  }
  async connected() {
    return (
      await Promise.all(
        featureConsumers.map(async (c) =>
          (await this.status(c)).authenticated ? c : null,
        ),
      )
    ).filter((c): c is FeatureConsumer => c !== null);
  }
}
