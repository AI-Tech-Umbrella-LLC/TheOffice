// Libro mayor de juguete para las pruebas de estados financieros NIIF: cuentas con tipo de Odoo y asientos
// (fecha, [cuenta, débito, crédito]). Sirve en dos formas: como insumos directos para src/lib/eeff.js y como
// instancia de Odoo simulado para el agente. Sin nombres de clientes reales.
import { periodosDe } from "../../src/lib/eeff.js";

// Un libro mayor de juguete: cuentas con tipo de Odoo y asientos (fecha, cuenta, débito, crédito). De ahí se arman
// los saldos a tres cortes y los movimientos de dos periodos, igual que lo hace el agente desde Odoo.
export const CUENTAS = [
  { id: 1, codigo: "1.01.01", nombre: "Caja y bancos", tipo: "asset_cash" }, { id: 2, codigo: "1.01.02", nombre: "Clientes", tipo: "asset_receivable" },
  { id: 3, codigo: "1.01.03", nombre: "Inventario de mercadería", tipo: "asset_current" }, { id: 4, codigo: "1.01.04", nombre: "IVA por cobrar", tipo: "asset_current" },
  { id: 5, codigo: "1.02.01", nombre: "Vehículos", tipo: "asset_fixed" }, { id: 6, codigo: "1.02.09", nombre: "Depreciación acumulada vehículos", tipo: "asset_fixed" },
  { id: 7, codigo: "2.01.01", nombre: "Proveedores", tipo: "liability_payable" }, { id: 8, codigo: "2.01.02", nombre: "IVA por pagar", tipo: "liability_current" },
  { id: 9, codigo: "2.01.03", nombre: "CCSS por pagar", tipo: "liability_current" }, { id: 10, codigo: "2.02.01", nombre: "Préstamo Banco Nacional", tipo: "liability_non_current" },
  { id: 11, codigo: "3.01.01", nombre: "Capital social", tipo: "equity" }, { id: 12, codigo: "3.02.01", nombre: "Utilidades acumuladas", tipo: "equity_unaffected" },
  { id: 13, codigo: "4.01.01", nombre: "Ventas", tipo: "income" }, { id: 14, codigo: "5.01.01", nombre: "Costo de ventas", tipo: "expense_direct_cost" },
  { id: 15, codigo: "5.04.01", nombre: "Salarios", tipo: "expense" }, { id: 16, codigo: "5.04.50", nombre: "Depreciación", tipo: "expense_depreciation" },
  { id: 17, codigo: "5.05.01", nombre: "Intereses bancarios", tipo: "expense" }, { id: 18, codigo: "5.09.01", nombre: "Impuesto sobre la renta", tipo: "expense" }
];
// asientos: [fecha, [[cuenta, debe, haber], ...]]
export const ASIENTOS = [
  ["2024-01-15", [[1, 10000000, 0], [11, 0, 10000000]]],                 // aporte de capital
  ["2024-03-01", [[5, 6000000, 0], [10, 0, 6000000]]],                   // vehículo con préstamo
  ["2024-06-30", [[2, 9000000, 0], [13, 0, 9000000]]], ["2024-06-30", [[14, 5000000, 0], [3, 0, 2000000], [7, 0, 3000000]]],
  ["2024-07-01", [[3, 2500000, 0], [7, 0, 2500000]]],
  ["2024-12-31", [[16, 600000, 0], [6, 0, 600000]]], ["2024-12-31", [[15, 1200000, 0], [9, 0, 1200000]]], ["2024-12-31", [[17, 300000, 0], [1, 0, 300000]]],
  ["2024-12-31", [[1, 7000000, 0], [2, 0, 7000000]]],                     // cobro a clientes
  // 2025: cierre del año anterior (traslado del resultado 2024 a utilidades acumuladas) — no es resultado de 2025
  ["2025-01-01", [[13, 9000000, 0], [14, 0, 5000000], [15, 0, 1200000], [16, 0, 600000], [17, 0, 300000], [12, 0, 1900000]]],
  ["2025-02-10", [[2, 12000000, 0], [13, 0, 12000000]]], ["2025-02-10", [[14, 6500000, 0], [3, 0, 500000], [7, 0, 6000000]]],
  ["2025-05-15", [[7, 8000000, 0], [1, 0, 8000000]]], ["2025-06-20", [[1, 11000000, 0], [2, 0, 11000000]]],
  ["2025-09-30", [[10, 1000000, 0], [1, 0, 1000000]]],                   // abono al préstamo
  ["2025-12-31", [[16, 600000, 0], [6, 0, 600000]]], ["2025-12-31", [[15, 1500000, 0], [9, 0, 1500000]]], ["2025-12-31", [[18, 400000, 0], [8, 0, 400000]]],
  ["2025-12-31", [[12, 500000, 0], [1, 0, 500000]]],                     // dividendos
  // 2026 (el año que se corta en setiembre): sin cierre de 2025 en Odoo
  ["2026-03-01", [[2, 8000000, 0], [13, 0, 8000000]]], ["2026-03-01", [[14, 4000000, 0], [7, 0, 4000000]]],
  ["2026-08-01", [[1, 6000000, 0], [2, 0, 6000000]]], ["2026-09-30", [[16, 450000, 0], [6, 0, 450000]]], ["2026-09-30", [[5, 1500000, 0], [10, 0, 1500000]]]
];
export function libro(asientos, { hasta, desde = null, soloTraslados = false }) {
  const m = new Map();
  for (const [fecha, lineas] of asientos) {
    if (fecha >= hasta || (desde && fecha < desde)) continue;
    const tipos = new Set(lineas.map(([c]) => CUENTAS.find(x => x.id === c).tipo));
    const esTraslado = [...tipos].some(t => /^equity/.test(t)) && [...tipos].some(t => /^(income|expense)/.test(t));
    if (soloTraslados && !esTraslado) continue;
    for (const [c, d, h] of lineas) { const x = m.get(c) || { debit: 0, credit: 0, balance: 0 }; x.debit += d; x.credit += h; x.balance += d - h; m.set(c, x); }
  }
  return m;
}
export function insumos(corte, comparativo = null) {
  const p = periodosDe(corte, comparativo);
  const saldo = hasta => new Map([...libro(ASIENTOS, { hasta })].map(([k, v]) => [k, v.balance]));
  const mov = (desde, hasta) => { const t = libro(ASIENTOS, { desde, hasta }), tr = libro(ASIENTOS, { desde, hasta, soloTraslados: true }); return new Map([...t].map(([k, v]) => [k, { ...v, trasladoDebit: tr.get(k)?.debit || 0, trasladoCredit: tr.get(k)?.credit || 0 }])); };
  return { cuentas: CUENTAS, saldos: { corte: saldo(p.actual.hasta), comparativo: saldo(p.anterior.hasta), inicioComparativo: saldo(p.anterior.desde) }, movimientos: { actual: mov(p.actual.desde, p.actual.hasta), anterior: mov(p.anterior.desde, p.anterior.hasta) } };
}


// La misma contabilidad como registros de Odoo (una compañía), para OdooSimulado.
export function instanciaOdoo({ companiaId = 7, nombre = "Comercial Ejemplo S.A." } = {}) {
  const cia = [companiaId, nombre];
  const moves = [], lines = []; let mid = 0, lid = 0;
  for (const [fecha, lineas] of ASIENTOS) {
    const id = ++mid;
    moves.push({ id, company_id: cia, move_type: "entry", state: "posted", date: fecha, name: `AS/${id}` });
    for (const [c, d, h] of lineas) { const cta = CUENTAS.find(x => x.id === c); lines.push({ id: ++lid, company_id: cia, move_id: [id, `AS/${id}`], move_type: "entry", date: fecha, parent_state: "posted", account_id: [cta.id, cta.nombre], debit: d, credit: h, balance: d - h, partner_id: false }); }
  }
  return {
    "res.company": [{ id: companiaId, name: nombre, vat: "3101000000" }],
    "account.account": CUENTAS.map(c => ({ id: c.id, code: c.codigo, name: c.nombre, account_type: c.tipo, company_ids: [companiaId] })),
    "account.move": moves, "account.move.line": lines
  };
}
