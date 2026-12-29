import { Notice, Plugin } from "obsidian";
import {
  confirmBulkUpdate,
  confirmCurrentUpdate,
  confirmMissingBlock,
  showUpdateCheck,
} from "./modals";
import {
  createAllUpdatePlans,
  createIndexingContext,
  createUpdatePlan,
  getIndexFileInfo,
  validateSettings,
} from "./indexing";
import type { IndexingContext } from "./indexing";
import { ConcordanceSettingTab, createDefaultSettings, normalizeSettings } from "./settings";
import type { ConcordanceSettings } from "./settings";
import type { UpdatePlan } from "./types";
import { formatLinkCounts } from "./ui";

export default class ConcordancePlugin extends Plugin {
  settings: ConcordanceSettings = createDefaultSettings();

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new ConcordanceSettingTab(this.app, this));

    this.addCommand({
      id: "update-current-index",
      name: "Update current index",
      callback: () => {
        void this.runCommand(() => this.updateCurrentIndex());
      },
    });

    this.addCommand({
      id: "update-all-indexes",
      name: "Update all indexes",
      callback: () => {
        void this.runCommand(() => this.updateAllIndexes());
      },
    });

    this.addCommand({
      id: "check-index-updates",
      name: "Check indexes for updates",
      callback: () => {
        void this.runCommand(() => this.checkIndexUpdates());
      },
    });
  }

  async loadSettings(): Promise<void> {
    this.settings = normalizeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /**
   * Commands fire and forget, so an error thrown inside one would otherwise
   * vanish. Tell the user something went wrong and keep the details in the
   * console.
   */
  private async runCommand(command: () => Promise<void>): Promise<void> {
    try {
      await command();
    } catch (error) {
      console.error("Concordance:", error);
      new Notice(`Concordance failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Write a plan only if the note still holds the content the plan was made
   * from. vault.process hands over what is on disk now; anything typed, synced
   * or changed by another plugin since the preview would be lost by writing
   * the planned content over it, so such a note is left as it is.
   */
  private async writePlan(plan: UpdatePlan & { nextContent: string }): Promise<boolean> {
    let written = false;

    await this.app.vault.process(plan.index.file, (current) => {
      if (current !== plan.sourceContent) {
        return current;
      }

      written = true;
      return plan.nextContent;
    });

    return written;
  }

  private context(): IndexingContext {
    return createIndexingContext(this.app);
  }

  private async updateCurrentIndex(): Promise<void> {
    if (!this.validateSettings()) {
      return;
    }

    const activeFile = this.app.workspace.getActiveFile();

    if (!activeFile) {
      new Notice("No active file.");
      return;
    }

    const context = this.context();
    const index = await getIndexFileInfo(context, activeFile, this.settings);
    if (!index) {
      new Notice(
        "Active file does not match the configured index filename pattern or contain a supported Concordance block.",
      );
      return;
    }

    let plan = await createUpdatePlan(context, index, this.settings, false);

    if (plan.status === "malformed-block") {
      new Notice(plan.error ?? "Generated index block is malformed; no changes were made.");
      return;
    }

    if (plan.status === "missing-block") {
      if (this.settings.missingBlockBehavior === "never") {
        new Notice("This index does not contain a generated index block.");
        return;
      }

      const shouldAddBlock = await confirmMissingBlock(this.app, index.file.basename);
      if (!shouldAddBlock) {
        new Notice("Concordance update canceled.");
        return;
      }

      plan = await createUpdatePlan(context, index, this.settings, true);
    }

    if (plan.status === "unchanged") {
      new Notice(`${index.file.basename} is already up to date.`);
      return;
    }

    if (!plan.nextContent) {
      new Notice("Concordance could not generate an update.");
      return;
    }

    const confirmed = await confirmCurrentUpdate(this.app, plan);
    if (!confirmed) {
      new Notice("Concordance update canceled.");
      return;
    }

    const written = await this.writePlan({ ...plan, nextContent: plan.nextContent });
    if (!written) {
      new Notice(
        `${index.file.basename} changed after the update was planned, so nothing was written. Run the command again.`,
      );
      return;
    }

    new Notice(`Updated ${index.file.basename}: ${formatLinkCounts(plan.stats)}`);
  }

  private async updateAllIndexes(): Promise<void> {
    const context = this.context();
    const initialPlans = await this.createAllPlansOrNotify(context);
    if (!initialPlans) {
      return;
    }

    const confirmation = await confirmBulkUpdate(this.app, initialPlans, this.settings);

    if (!confirmation.confirmed) {
      new Notice("Concordance bulk update canceled.");
      return;
    }

    const plans = confirmation.addMissingBlocks
      ? await Promise.all(
          initialPlans.map((plan) => {
            if (plan.status === "missing-block") {
              return createUpdatePlan(context, plan.index, this.settings, true);
            }

            return Promise.resolve(plan);
          }),
        )
      : initialPlans;

    const writablePlans = plans.filter(
      (plan): plan is UpdatePlan & { nextContent: string } =>
        plan.status === "changed" && plan.nextContent !== null,
    );

    let updated = 0;
    const changedSincePlan: string[] = [];
    const failed: string[] = [];

    // One note failing, for example because it was deleted while the
    // confirmation was open, must not stop the rest or go unreported.
    for (const plan of writablePlans) {
      try {
        if (await this.writePlan(plan)) {
          updated += 1;
        } else {
          changedSincePlan.push(plan.index.file.basename);
        }
      } catch (error) {
        console.error(`Concordance: could not update ${plan.index.file.path}`, error);
        failed.push(plan.index.file.basename);
      }
    }

    const skipped = plans.filter(
      (plan) => plan.status === "missing-block" || plan.status === "malformed-block",
    ).length;

    const parts = [`Updated ${updated} index(es). Skipped ${skipped}.`];
    if (changedSincePlan.length > 0) {
      parts.push(
        `Left alone because they changed after the update was planned: ${changedSincePlan.join(", ")}.`,
      );
    }
    if (failed.length > 0) {
      parts.push(`Failed: ${failed.join(", ")}. See the developer console.`);
    }

    new Notice(parts.join(" "));
  }

  private async checkIndexUpdates(): Promise<void> {
    const plans = await this.createAllPlansOrNotify(this.context());
    if (!plans) {
      return;
    }

    await showUpdateCheck(this.app, plans);
  }

  private async createAllPlansOrNotify(context: IndexingContext): Promise<UpdatePlan[] | null> {
    if (!this.validateSettings()) {
      return null;
    }

    const plans = await createAllUpdatePlans(context, this.settings);

    if (plans.length === 0) {
      new Notice("No index files found.");
      return null;
    }

    return plans;
  }

  private validateSettings(): boolean {
    const validationError = validateSettings(this.settings);
    if (validationError) {
      new Notice(validationError);
      return false;
    }

    return true;
  }
}
