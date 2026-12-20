import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { FileBlob, SpreadsheetFile } from '@oai/artifact-tool';

const repoRequire = createRequire('D:/arya-tarray-dashboard/backend/package.json');
repoRequire('dotenv').config({ path: 'D:/arya-tarray-dashboard/backend/.env' });
const { PrismaClient, Prisma } = repoRequire('@prisma/client');

const folder = 'C:/Users/Frydo/Downloads/Presentasi';
const inputPath = `${folder}/arya-tarray-event-code-template.xlsx`;
const outputPath = `${folder}/Arya_Tarray_Event_Code_Current_Configuration.xlsx`;

const dbUrl = new URL(process.env.DATABASE_URL ?? '');
if (dbUrl.hostname !== '127.0.0.1' || (dbUrl.port || '3306') !== '3306' || dbUrl.pathname !== '/arya_tarray_prod') {
  throw new Error('Database target is not the approved local arya_tarray_prod');
}

const db = new PrismaClient();
const amount = (value) => value == null ? null : Number(value.toString());
const status = (value) => value ? 'Active' : 'Inactive';
const displayDate = (value) => value ? value.toISOString().slice(0, 10) : null;
const fill = (sheet, headers, rows, widths, dateColumns = [], moneyColumns = []) => {
  const lastColumn = headers.length;
  sheet.showGridLines = false;
  sheet.getRangeByIndexes(0, 0, 1, lastColumn).values = [headers];
  const header = sheet.getRangeByIndexes(0, 0, 1, lastColumn);
  header.format.fill = '#7A1F2B';
  header.format.font.bold = true;
  header.format.font.color = '#FFFFFF';
  header.format.rowHeight = 30;
  header.format.wrapText = true;
  header.format.horizontalAlignment = 'center';
  if (rows.length) {
    sheet.getRangeByIndexes(1, 0, rows.length, lastColumn).values = rows;
    sheet.getRangeByIndexes(1, 0, rows.length, lastColumn).format.rowHeight = 23;
  }
  widths.forEach((width, index) => { sheet.getRangeByIndexes(0, index, Math.max(rows.length + 1, 1), 1).format.columnWidth = width; });
  for (const index of dateColumns) {
    const range = sheet.getRangeByIndexes(1, index, Math.max(rows.length, 1), 1);
    range.format.numberFormat = 'yyyy-mm-dd';
    range.format.horizontalAlignment = 'center';
  }
  for (const index of moneyColumns) sheet.getRangeByIndexes(1, index, Math.max(rows.length, 1), 1).format.numberFormat = '#,##0.00';
  headers.forEach((name, index) => {
    if (name === 'Status') sheet.getRangeByIndexes(1, index, Math.max(rows.length, 1), 1).format.horizontalAlignment = 'center';
  });
  sheet.freezePanes.freezeRows(1);
};

try {
  const snapshot = await db.$transaction(async tx => {
    const [target] = await tx.$queryRawUnsafe('SELECT DATABASE() AS db_name, @@port AS db_port, NOW(3) AS snapshot_at');
    if (target.db_name !== 'arya_tarray_prod' || Number(target.db_port) !== 3306) throw new Error('Database target changed');
    const [events, movements, migrations] = await Promise.all([
      tx.eventCode.findMany({ orderBy: { code: 'asc' }, include: {
        children: { orderBy: [{ displayOrder: 'asc' }, { childCode: 'asc' }], include: { itemSaleConfig: true } },
        campaigns: { orderBy: { createdAt: 'asc' } }, timeRule: true
      } }),
      tx.itemSaleInventoryMovement.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      tx.$queryRawUnsafe('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY started_at')
    ]);
    return { events, movements, migrations, at: target.snapshot_at };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

  const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
  const master = workbook.worksheets.getItem('Event Codes');
  if (JSON.stringify(master.getRange('A1:F1').values[0]) !== JSON.stringify(['Event Code', 'Event Name', 'Category', 'Description', 'Status', 'Type'])) {
    throw new Error('The downloaded template has unexpected master headers');
  }
  const masterRows = snapshot.events.map(e => [e.code, e.eventName, e.category, e.description, status(e.activeFlag), e.eventType]);
  master.getRange(`A2:F${masterRows.length + 1}`).values = masterRows;
  master.getRange(`A2:A${masterRows.length + 1}`).format.numberFormat = '@';
  master.getRange(`A2:F${masterRows.length + 1}`).format.rowHeight = 23;
  master.getRange('E2:E1000').dataValidation = { list: { source: ['Active', 'Inactive'], inCellDropDown: true }, allowBlank: false };
  master.getRange('F2:F1000').dataValidation = { list: { source: ['STANDARD', 'CAMPAIGN', 'TIME_BASED', 'ITEM_SALE'], inCellDropDown: true }, allowBlank: true };
  master.freezePanes.freezeRows(1);
  const masterTable = master.tables.add(`A1:F${masterRows.length + 1}`, true, 'CurrentEventCodes');
  masterTable.showFilterButton = true;
  masterTable.style = 'TableStyleMedium9';
  master.getRange('A1:F1').format.fill = '#7A1F2B';
  master.getRange('A1:F1').format.font.color = '#FFFFFF';

  const instructions = workbook.worksheets.getItem('Instructions');
  instructions.getRange('A1:B1').values = [['Existing Event Codes', 'Snapshot of current arya_tarray_prod configuration. Existing codes cannot be imported again through Bulk Upload.']];
  instructions.getRange('A11:B13').values = [
    ['Use', 'Event Codes lists existing master records. The other sheets document their saved configuration.'],
    ['Upload', 'Do not upload this filled snapshot. Bulk Upload accepts only new Event Codes and rejects codes already in the database.'],
    ['New codes', 'Download a fresh blank template from the application before adding new Event Codes.']
  ];

  const details = workbook.worksheets.add('Event Details');
  const detailRows = snapshot.events.map(e => [e.code, e.eventName, e.eventType, status(e.activeFlag), amount(e.openingBalance), e.openingBalanceDate, e.openingBalanceRemark, amount(e.initialAccumulatedProfit), e.lastProfitCalculationDate, e.initialProfitRemark]);
  fill(details,
    ['Event Code', 'Event Name', 'Type', 'Status', 'Opening Balance (IDR)', 'Opening Date', 'Opening Remark', 'Initial Profit (IDR)', 'Profit Cutoff', 'Initial Profit Remark'],
    detailRows,
    [15, 24, 18, 13, 23, 18, 38, 22, 18, 38], [5, 8], [4, 7]);

  const children = snapshot.events.flatMap(e => e.children.map(c => ({ event: e, child: c })));
  const childRows = children.map(({event:e, child:c}) => [e.code, e.eventName, e.eventType, c.childCode, c.childName, c.description, c.displayOrder, status(c.activeFlag), c.standaloneItem ? 'Internal standalone item' : 'Child', amount(c.initialAccumulatedProfit), c.lastProfitCalculationDate, c.initialProfitRemark, amount(c.unitAmount), c.durationMonths, c.capacity]);
  const childSheet = workbook.worksheets.add('Children');
  fill(childSheet,
    ['Parent Code', 'Parent Name', 'Type', 'Child Code', 'Child Name', 'Description', 'Display Order', 'Status', 'Inventory Owner', 'Initial Profit (IDR)', 'Profit Cutoff', 'Initial Profit Remark', 'Time Unit Amount (IDR)', 'Duration (months)', 'Capacity'],
    childRows,
    [15, 24, 18, 22, 25, 34, 16, 13, 27, 22, 18, 38, 25, 20, 13], [10], [9, 12]);

  const campaignRows = snapshot.events.flatMap(e => e.campaigns.map(c => {
    const owner = c.eventCodeChildId ? e.children.find(ch => ch.id === c.eventCodeChildId) : null;
    if (c.eventCodeChildId && !owner) throw new Error(`Campaign owner missing for ${e.code}`);
    return [e.code, e.eventName, owner?.childCode ?? null, owner?.childName ?? 'Parent', c.campaignName, c.startDate, c.endDate, amount(c.targetAmount), status(c.activeFlag), c.remark];
  }));
  const campaigns = workbook.worksheets.add('Campaigns');
  fill(campaigns,
    ['Event Code', 'Event Name', 'Child Code', 'Owner', 'Campaign Name', 'Start Date', 'End Date', 'Target (IDR)', 'Status', 'Remark'],
    campaignRows, [15, 24, 20, 24, 28, 17, 17, 22, 13, 38], [5, 6], [7]);

  const timeRows = snapshot.events.filter(e => e.eventType === 'TIME_BASED').flatMap(e => {
    const realChildren = e.children.filter(c => !c.standaloneItem);
    if (realChildren.length) return realChildren.map(c => [e.code, e.eventName, c.childCode, c.childName, amount(c.unitAmount), c.durationMonths, c.capacity, c.unitAmount != null && c.durationMonths != null && c.capacity != null ? status(c.activeFlag) : 'Not configured', null]);
    const rule = e.timeRule;
    return [[e.code, e.eventName, null, 'Parent', amount(rule?.unitAmount), rule?.durationMonths ?? null, null, rule ? status(rule.activeFlag) : 'Not configured', rule?.remark ?? null]];
  });
  const time = workbook.worksheets.add('Time Based');
  fill(time,
    ['Event Code', 'Event Name', 'Child Code', 'Rule Owner', 'Unit Amount (IDR)', 'Duration (months)', 'Capacity', 'Status', 'Remark'],
    timeRows, [15, 24, 20, 24, 23, 20, 13, 20, 38], [], [4]);

  const movementByChild = new Map();
  for (const m of snapshot.movements) {
    const row = movementByChild.get(m.eventCodeChildId) ?? { count: 0, net: 0 };
    row.count += 1;
    row.net += m.quantityDelta;
    movementByChild.set(m.eventCodeChildId, row);
  }
  const itemRows = children.filter(({event:e, child:c}) => e.eventType === 'ITEM_SALE' && c.itemSaleConfig).map(({event:e, child:c}) => {
    const item = c.itemSaleConfig;
    const movement = movementByChild.get(c.id) ?? { count: 0, net: 0 };
    return [e.code, e.eventName, c.childCode, c.childName, c.standaloneItem ? 'Standalone item' : 'Child item', amount(item.unitPrice), item.stockOnHand, item.version, movement.count, movement.net, status(c.activeFlag)];
  });
  const items = workbook.worksheets.add('Item Sale');
  fill(items,
    ['Event Code', 'Event Name', 'Item Code', 'Item Name', 'Owner Type', 'Unit Price (IDR)', 'Stock on Hand', 'Config Version', 'Ledger Rows', 'Ledger Net Quantity', 'Status'],
    itemRows, [15, 24, 20, 25, 22, 22, 19, 19, 16, 23, 13], [], [5]);

  const movementRows = snapshot.movements.map(m => {
    const match = children.find(({child:c}) => c.id === m.eventCodeChildId);
    if (!match) throw new Error('Inventory movement has no matching child');
    return [match.event.code, match.child.childCode, m.movementType, m.quantityDelta, m.stockBefore, m.stockAfter, m.sourceReference, m.reason, m.createdAt];
  });
  const ledger = workbook.worksheets.add('Inventory Ledger');
  fill(ledger,
    ['Event Code', 'Item Code', 'Movement Type', 'Quantity Delta', 'Stock Before', 'Stock After', 'Source Reference', 'Reason', 'Created At'],
    movementRows, [15, 22, 20, 19, 17, 17, 46, 40, 22], [8]);
  ledger.getRange(`G2:H${movementRows.length + 1}`).format.wrapText = true;
  ledger.getRange(`A2:I${movementRows.length + 1}`).format.rowHeight = 36;

  const review = workbook.worksheets.add('Review Notes');
  fill(review, ['Item', 'Current State'], [
    ['Database', 'arya_tarray_prod at 127.0.0.1:3306'],
    ['Snapshot time', displayDate(snapshot.at)],
    ['Applied migrations', snapshot.migrations.length],
    ['Event Codes', snapshot.events.length],
    ['Children', children.length],
    ['Campaigns', campaignRows.length],
    ['Item Sale configurations', itemRows.length],
    ['001 Operasional', 'Parent initial profit and child initial profits are both configured. Event Profit report flags the parent total UNVERIFIED for review.'],
    ['004 Pelita', 'Parent Time Based rule is not configured.'],
    ['Bulk Upload', 'Existing codes in this workbook are for review; they cannot be uploaded as new codes.']
  ], [30, 105]);
  review.getRange('B9:B11').format.wrapText = true;
  review.getRange('B9:B11').format.rowHeight = 45;

  workbook.recalculate();
  const exported = await SpreadsheetFile.exportXlsx(workbook);
  await exported.save(outputPath);
  const reopened = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
  const actualMaster = reopened.worksheets.getItem('Event Codes').getRange(`A2:F${masterRows.length + 1}`).values;
  if (JSON.stringify(actualMaster) !== JSON.stringify(masterRows)) throw new Error('Saved Event Codes do not match the database snapshot');
  const cleanCell = value => value instanceof Date ? value.toISOString() : value ?? null;
  const compareRows = (name, rows, width) => {
    const actual = reopened.worksheets.getItem(name).getRangeByIndexes(1, 0, rows.length, width).values;
    const expected = rows.map(row => row.map(cleanCell));
    if (JSON.stringify(actual.map(row => row.map(cleanCell))) !== JSON.stringify(expected)) throw new Error(`Saved ${name} values differ from database snapshot`);
  };
  compareRows('Event Details', detailRows, 10);
  compareRows('Children', childRows, 15);
  compareRows('Campaigns', campaignRows, 10);
  compareRows('Time Based', timeRows, 9);
  compareRows('Item Sale', itemRows, 11);
  compareRows('Inventory Ledger', movementRows, 9);
  const checks = [
    ['Children', children.length], ['Campaigns', campaignRows.length], ['Time Based', timeRows.length],
    ['Item Sale', itemRows.length], ['Inventory Ledger', movementRows.length]
  ];
  for (const [name, expected] of checks) {
    const sheet = reopened.worksheets.getItem(name);
    if (sheet.getRangeByIndexes(1, 0, expected, 1).values.filter(row => row[0] != null).length !== expected) throw new Error(`Saved ${name} sheet has missing rows`);
  }
  for (const name of ['Event Codes', 'Instructions', 'Event Details', 'Children', 'Campaigns', 'Time Based', 'Item Sale', 'Inventory Ledger', 'Review Notes']) {
    const view = await workbook.render({ sheetName: name, range: name === 'Children' ? 'A1:J10' : name === 'Event Details' ? 'A1:J9' : name === 'Item Sale' ? 'A1:K4' : name === 'Review Notes' ? 'A1:B11' : 'A1:J13', scale: 1, format: 'png' });
    await fs.writeFile(`D:/arya-tarray-dashboard/.codex-export-work/preview-${name.replace(/\s+/g, '-').toLowerCase()}.png`, new Uint8Array(await view.arrayBuffer()));
  }
  console.log(JSON.stringify({ outputPath, sourceEvents: snapshot.events.length, children: children.length, campaigns: campaignRows.length, timeRules: timeRows.length, itemConfigs: itemRows.length, inventoryMovements: movementRows.length, migrations: snapshot.migrations.length }));
} finally {
  await db.$disconnect();
}
