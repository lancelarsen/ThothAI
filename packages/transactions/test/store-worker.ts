import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { digestInstallationState } from "../../contracts/src/installation.js";
import { openTransactionStore, TRANSACTION_STORE_FILENAME, type OpenTransactionStoreOptions } from "../src/store.js";

const input = JSON.parse(process.argv[2]!) as {action:string;options:Omit<OpenTransactionStoreOptions,"assertLease">;transactionId:string};
const reply = (value: unknown): void => { process.send!(value,() => process.exit(0)); };
try {
  if (input.action === "uncommitted") {
    // Test-only raw writer: force dirty pages toward disk, stop without COMMIT,
    // and let the parent terminate this separate process while the journal is hot.
    const path = join(input.options.storageRoot,TRANSACTION_STORE_FILENAME);
    const db = new DatabaseSync(path,{defensive:true,allowExtension:false});
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA cache_size=1; BEGIN IMMEDIATE;");
    db.prepare("UPDATE installation SET record_json=? WHERE id=1").run("interrupted installation");
    db.prepare("UPDATE transactions SET record_json=? WHERE transaction_id=?").run("x".repeat(2*1024*1024),input.transactionId);
    process.send!({ready:true,journalBytes:statSync(`${path}-journal`).size});
    setInterval(() => {},1000);
  } else {
    // Store-only tests supply an asserted fixture lease. Native lease enforcement
    // belongs to the separate physical workspace tests, not this worker.
    const store = openTransactionStore({...input.options,assertLease:() => {}});
    const record = store.loadTransaction(input.transactionId);
    if (input.action === "commit-exit") {
      store.saveTransaction({...record,phase:"running"});
      store.commitInstallation(digestInstallationState(record.core.before),record.core.after);
      reply({committed:true}); // Deliberately no close or completion-journal write.
    } else reply({state:store.readInstallation(),record:store.loadTransaction(input.transactionId),pending:store.pendingTransactions()});
  }
} catch (error) { process.send!({error:error instanceof Error ? error.message : String(error)},() => process.exit(1)); }
