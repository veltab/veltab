import { test } from "bun:test";
import { createFakeHost } from "../src/fake-host";
import { hostContractTests } from "../src/host-contract-tests";

// Every BrowserHost implementation runs this suite; the in-memory
// host runs it in every `bun run check`.
hostContractTests({ test }, () => createFakeHost());
