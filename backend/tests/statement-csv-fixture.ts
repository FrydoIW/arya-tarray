export function statementCsv(options: { account?: string; period?: string; opening?: string; rows?: string[]; debit?: string; credit?: string; closing?: string } = {}) {
  return Buffer.from([
    '"Informasi Rekening - Mutasi Rekening"," ",""',
    '',
    `"No. rekening : ${options.account ?? "0123456789"}"`,
    '"Nama : SYNTHETIC TEST ACCOUNT"',
    `"Periode : ${options.period ?? "31/12/2025 - 02/01/2026"}"`,
    '"Kode Mata Uang : Rp"',
    'Tanggal Transaksi,Keterangan,Cabang,Jumlah,Saldo',
    ...(options.rows ?? [
      '31/12,"BI-FAST CR TRANSFER   DR 001 SAMPLE SENDER  ",0042,100.01 CR,"1,100.01"',
      '01/01,"TRSF E-BANKING CR 0101/FTSCY/AB123 100.01 THANKS, SAMPLE NAME",0042,100.01 CR,"1,200.02"',
      '02/01,BIAYA ADM,0000,0.02 DB,"1,200.00"'
    ]),
    `"Saldo Awal : ${options.opening ?? "1,000.00"}"`,
    options.debit ?? '"Mutasi Debet : 0.02",1',
    options.credit ?? '"Mutasi Kredit : 200.02",2',
    `"Saldo Akhir : ${options.closing ?? "1,200.00"}"`,
    ''
  ].join("\r\n"));
}
