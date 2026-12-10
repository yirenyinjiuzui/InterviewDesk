import { checkHistoryBackup } from './check-history-backup';

const result = checkHistoryBackup(process.argv.slice(2));
console.log(result.message);
process.exitCode = result.exitCode;
