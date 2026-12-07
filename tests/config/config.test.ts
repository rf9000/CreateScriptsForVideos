import { describe, expect, it } from "bun:test";
import { join, resolve } from "node:path";
import { loadConfig } from "../../src/config/index.ts";

const validEnv: Record<string, string> = {
  AZURE_DEVOPS_PAT: "test-pat-token",
  AZURE_DEVOPS_ORG: "my-org",
  AZURE_DEVOPS_PROJECT: "my-project",
};

describe("loadConfig", () => {
  it("returns correct AppConfig for valid env", () => {
    const config = loadConfig(validEnv);

    expect(config.pat).toBe("test-pat-token");
    expect(config.org).toBe("my-org");
    expect(config.orgUrl).toBe("https://dev.azure.com/my-org");
    expect(config.project).toBe("my-project");
  });

  it("throws when AZURE_DEVOPS_PAT is missing", () => {
    const env = { ...validEnv };
    delete env.AZURE_DEVOPS_PAT;
    expect(() => loadConfig(env)).toThrow("Invalid configuration");
  });

  it("does not require Azure DevOps settings when requireAdo is false (local briefs)", () => {
    const env = { ...validEnv };
    delete env.AZURE_DEVOPS_PAT;
    delete env.AZURE_DEVOPS_ORG;
    delete env.AZURE_DEVOPS_PROJECT;
    const config = loadConfig(env, { requireAdo: false });
    expect(config.pat).toBe("");
    expect(config.org).toBe("");
  });

  it("throws when AZURE_DEVOPS_ORG is missing", () => {
    const env = { ...validEnv };
    delete env.AZURE_DEVOPS_ORG;
    expect(() => loadConfig(env)).toThrow("Invalid configuration");
  });

  it("throws when AZURE_DEVOPS_PROJECT is missing", () => {
    const env = { ...validEnv };
    delete env.AZURE_DEVOPS_PROJECT;
    expect(() => loadConfig(env)).toThrow("Invalid configuration");
  });

  it("makes a continia CLI path with a folder absolute, and leaves a command name for PATH", () => {
    expect(loadConfig({ ...validEnv, CONTINIA_CLI_PATH: ".tools/continia.exe" }).continiaCliPath).toBe(resolve(".tools/continia.exe"));
    expect(loadConfig({ ...validEnv, CONTINIA_CLI_PATH: "continia" }).continiaCliPath).toBe("continia");
  });

  it("applies default values when optional vars are absent", () => {
    const config = loadConfig(validEnv);

    expect(config.pollIntervalMinutes).toBe(5);
    expect(config.continiaCliPath).toBe("continia");
    expect(config.envProfileId).toBe("");
    expect(config.envReadyTimeoutMinutes).toBe(15);
    expect(config.stages.generate).toEqual({
      model: "claude-sonnet-4-6",
      effort: undefined,
      maxTurns: 150,
      maxBudgetUsd: undefined,
      timeoutMinutes: 60,
    });
    expect(config.stages.validate.maxTurns).toBe(60);
    expect(config.stages.deploy.timeoutMinutes).toBe(45);
    expect(config.stages.recording).toMatchObject({ maxTurns: 60, timeoutMinutes: 30 });
  });

  it("overrides defaults when optional vars are provided", () => {
    const env = {
      ...validEnv,
      POLL_INTERVAL_MINUTES: "30",
      CLAUDE_MODEL: "claude-opus-4-6",
      CLAUDE_EFFORT: "high",
      CONTINIA_ENV_PROFILE_ID: "prof-9",
    };

    const config = loadConfig(env);

    expect(config.pollIntervalMinutes).toBe(30);
    expect(config.envProfileId).toBe("prof-9");
    for (const stage of Object.values(config.stages)) {
      expect(stage.model).toBe("claude-opus-4-6");
      expect(stage.effort).toBe("high");
    }
  });

  it("derives orgUrl from org name", () => {
    const env = { ...validEnv, AZURE_DEVOPS_ORG: "contoso" };
    const config = loadConfig(env);
    expect(config.orgUrl).toBe("https://dev.azure.com/contoso");
  });

  describe("script-generator config", () => {
    it("reads AZURE_DEVOPS_AREA_PATH into areaPath", () => {
      const env = {
        ...validEnv,
        AZURE_DEVOPS_AREA_PATH: "Continia Software\\Continia Banking",
      };
      const config = loadConfig(env);
      expect(config.areaPath).toBe("Continia Software\\Continia Banking");
    });

    it("defaults areaPath to an empty string", () => {
      const config = loadConfig(validEnv);
      expect(config.areaPath).toBe("");
    });

    it("defaults createScriptTag to 'create script'", () => {
      expect(loadConfig(validEnv).createScriptTag).toBe("create script");
    });

    it("overrides createScriptTag via CREATE_SCRIPT_TAG", () => {
      const config = loadConfig({ ...validEnv, CREATE_SCRIPT_TAG: "record-me" });
      expect(config.createScriptTag).toBe("record-me");
    });

    it("has the Banking product at ./continia-banking by default", () => {
      const config = loadConfig(validEnv);
      expect(config.products.map((p) => p.key)).toEqual(["banking"]);
      expect(config.products[0]!.repoPath).toBe(resolve("continia-banking"));
    });

    it("PRODUCT_REPOS_DIR moves every repo", () => {
      const config = loadConfig({ ...validEnv, PRODUCT_REPOS_DIR: "/repos" });
      expect(config.products[0]!.repoPath).toBe(resolve("/repos/continia-banking"));
    });

    it("CONTINIA_BANKING_PATH overrides the Banking repo only", () => {
      const config = loadConfig({ ...validEnv, PRODUCT_REPOS_DIR: "/repos", CONTINIA_BANKING_PATH: "/elsewhere/banking" });
      expect(config.products[0]!.repoPath).toBe(resolve("/elsewhere/banking"));
    });

    it("defaults workspaceOutputDir to ./output and overrides it", () => {
      expect(loadConfig(validEnv).workspaceOutputDir).toBe("./output");
      expect(
        loadConfig({ ...validEnv, WORKSPACE_OUTPUT_DIR: "/tmp/out" }).workspaceOutputDir,
      ).toBe("/tmp/out");
    });

    it("defaults pteOutputDir to workspaceOutputDir when PTE_OUTPUT_DIR absent", () => {
      const config = loadConfig({ ...validEnv, WORKSPACE_OUTPUT_DIR: "/tmp/out" });
      expect(config.pteOutputDir).toBe("/tmp/out");
    });

    it("uses PTE_OUTPUT_DIR when provided", () => {
      const config = loadConfig({
        ...validEnv,
        WORKSPACE_OUTPUT_DIR: "/tmp/out",
        PTE_OUTPUT_DIR: "/tmp/pte",
      });
      expect(config.pteOutputDir).toBe("/tmp/pte");
    });

    it("applies per-stage overrides on top of the shared defaults", () => {
      const config = loadConfig({
        ...validEnv,
        CLAUDE_MODEL: "model-default",
        STAGE_GENERATE_MODEL: "model-big",
        STAGE_GENERATE_EFFORT: "xhigh",
        STAGE_GENERATE_MAX_TURNS: "300",
        STAGE_GENERATE_MAX_BUDGET_USD: "12.5",
        STAGE_GENERATE_TIMEOUT_MINUTES: "90",
        STAGE_DEPLOY_MODEL: "",
      });
      expect(config.stages.generate).toEqual({
        model: "model-big",
        effort: "xhigh",
        maxTurns: 300,
        maxBudgetUsd: 12.5,
        timeoutMinutes: 90,
      });
      expect(config.stages.deploy.model).toBe("model-default");
    });

    it("rejects an invalid stage override", () => {
      expect(() => loadConfig({ ...validEnv, STAGE_VALIDATE_EFFORT: "huge" })).toThrow(
        "STAGE_VALIDATE_EFFORT",
      );
    });

    it("treats empty values as unset", () => {
      const config = loadConfig({ ...validEnv, POLL_INTERVAL_MINUTES: "", CLAUDE_MODEL: "" });
      expect(config.pollIntervalMinutes).toBe(5);
      expect(config.stages.validate.model).toBe("claude-sonnet-4-6");
    });

    it("defaults outputRetentionDays to 14", () => {
      const config = loadConfig(validEnv);
      expect(config.outputRetentionDays).toBe(14);
    });

    it("defaults the video settings", () => {
      const config = loadConfig(validEnv);
      expect(config.createVideoTag).toBe("create video");
      expect(config.openaiApiKey).toBe("");
      expect(config.videoLocale).toBe("en-US");
      expect(config.videoHeaded).toBe(false);
    });

    it("reads the video settings", () => {
      const config = loadConfig({
        ...validEnv,
        CREATE_VIDEO_TAG: "record video",
        OPENAI_API_KEY: "sk-test",
        VIDEO_LOCALE: "da-DK",
        VIDEO_HEADED: "true",
      });
      expect(config.createVideoTag).toBe("record video");
      expect(config.openaiApiKey).toBe("sk-test");
      expect(config.videoLocale).toBe("da-DK");
      expect(config.videoHeaded).toBe(true);
    });

    it("reads a custom OUTPUT_RETENTION_DAYS", () => {
      const config = loadConfig({ ...validEnv, OUTPUT_RETENTION_DAYS: "0" });
      expect(config.outputRetentionDays).toBe(0);
    });

    it("puts the run ledger in STATE_DIR unless COST_LOG_PATH overrides it", () => {
      expect(loadConfig(validEnv).costLogPath).toBe(join(".state", "cost-ledger.jsonl"));
      expect(loadConfig({ ...validEnv, STATE_DIR: "/app/.state" }).costLogPath).toBe(join("/app/.state", "cost-ledger.jsonl"));
      expect(loadConfig({ ...validEnv, COST_LOG_PATH: "/x/l.jsonl" }).costLogPath).toBe("/x/l.jsonl");
    });

    it("reads the PR branch demo settings", () => {
      expect(loadConfig(validEnv).prBranchDemos).toBe(true);
      expect(loadConfig({ ...validEnv, PR_BRANCH_DEMOS: "false" }).prBranchDemos).toBe(false);
      expect(loadConfig(validEnv).branchDeployTimeoutMinutes).toBe(45);
      expect(loadConfig({ ...validEnv, BRANCH_DEPLOY_TIMEOUT_MINUTES: "10" }).branchDeployTimeoutMinutes).toBe(10);
      expect(() => loadConfig({ ...validEnv, BRANCH_DEPLOY_TIMEOUT_MINUTES: "0" })).toThrow("Invalid configuration");
      expect(loadConfig(validEnv).stateDir).toBe(".state");
      expect(loadConfig({ ...validEnv, STATE_DIR: "/app/.state" }).stateDir).toBe("/app/.state");
    });

    it("picks the continia auth method: explicit, else api-token with a token, else azure-ad", () => {
      expect(loadConfig({ ...validEnv, CONTINIA_API_TOKEN: "t" }).continiaAuthMethod).toBe("api-token");
      expect(loadConfig({ ...validEnv, CONTINIA_API_TOKEN: "" }).continiaAuthMethod).toBe("azure-ad");
      expect(loadConfig({ ...validEnv, CONTINIA_API_TOKEN: "t", CONTINIA_AUTH_METHOD: "azure-ad" }).continiaAuthMethod).toBe("azure-ad");
      expect(() => loadConfig({ ...validEnv, CONTINIA_AUTH_METHOD: "oauth" })).toThrow("CONTINIA_AUTH_METHOD");
    });

    it("reads LSP_PLUGIN_PATH", () => {
      const config = loadConfig({ ...validEnv, LSP_PLUGIN_PATH: "/plugins/lsp" });
      expect(config.lspPluginPath).toBe("/plugins/lsp");
    });

    it("reads CONTINIA_API_TOKEN and defaults it to empty", () => {
      expect(loadConfig(validEnv).continiaApiToken).toBe("");
      expect(
        loadConfig({ ...validEnv, CONTINIA_API_TOKEN: "tok-123" }).continiaApiToken,
      ).toBe("tok-123");
    });

    it("defaults WATCH_CONCURRENCY to 1 and coerces values", () => {
      expect(loadConfig(validEnv).watchConcurrency).toBe(1);
      expect(loadConfig({ ...validEnv, WATCH_CONCURRENCY: "3" }).watchConcurrency).toBe(3);
    });
  });

  it("CONTROL_PORT: unset or blank means no control API, a number is the port", () => {
    expect(loadConfig(validEnv).controlPort).toBeUndefined();
    expect(loadConfig({ ...validEnv, CONTROL_PORT: "  " }).controlPort).toBeUndefined();
    expect(loadConfig({ ...validEnv, CONTROL_PORT: "8080" }).controlPort).toBe(8080);
    expect(() => loadConfig({ ...validEnv, CONTROL_PORT: "70000" })).toThrow("Invalid configuration");
  });
});
