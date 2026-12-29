// Pagos pendientes del cierre contra los extractos bancarios (Error 48 del log del 27-dic).
//
// Cierre propone el asiento que liquida lo que arrastra (IVA, CCSS, retenciones, salarios) con la fecha del último
// día del mes y el banco que la cuenta usó antes, sin mirar si el pago está en el banco. Aquí, antes de dejarlo en la
// cola, se busca el pago en los extractos cargados de la compañía:
//   · está       → el asiento toma del extracto la fecha, el monto y el banco, y lo dice;
//   · no aparece → se propone igual, con el aviso de confirmar que no esté pagado (pudo cancelarse con créditos
//                  fiscales o saldos a favor: se puede verificar en la OVi con el plugin de Hacienda);
//   · sin extractos de la compañía → se propone igual y se pide cargarlos.
// No es un proceso aparte: el resultado viaja en el aviso y en la contrapartida del mismo asiento. Solo compara
// montos en colones contra extractos de cuentas en colones; nada se escribe en Odoo.
import { colones } from "./contable.js";

const r2 = x => Math.round((Number(x) || 0) * 100) / 100;
const TOLERANCIA = 1;                                   // colones: el banco y la declaración pueden diferir por redondeo
const enColones = e => !e.moneda || /^(CRC|colon|colón|₡)/i.test(String(e.moneda));
const esDeHacienda = a => /\|iva$/.test(a.clave || "") || /iva|retenci|renta/i.test(`${a.referencia || ""} ${a.motivo || ""}`);

// sugeridos: los de Cierre. extractos: db.extractos({estado:"activo"}). lineas: db.lineasExtracto({estados:["pendiente"]}).
// cuentasDeBanco: Map diarioId → { cuentaId, cuenta } (la cuenta contable del diario del banco), si se pudo leer.
export function verificarPagos(sugeridos, { extractos = [], lineas = [], cuentasDeBanco = new Map(), mes = null } = {}) {
  const usadas = new Set();
  const resumen = { hallados: 0, noAparecen: 0, sinExtractos: 0 };
  const out = sugeridos.map(a => {
    const iPago = a.lineas.findIndex(l => l.rol === "contrapartida" && Number(l.credito) > 0);
    if (iPago < 0) return a;                            // se compensa entero, no hay pago que buscar
    const monto = r2(a.lineas[iPago].credito), periodo = a.mes || mes;
    const mios = extractos.filter(e => e.compania_id === a.companiaId && enColones(e));
    if (!mios.length) {
      resumen.sinExtractos++;
      return { ...a, pago: { estado: "sin-extractos" },
        aviso: `No hay extractos bancarios cargados de esta compañía: súbalos en Extractos y el pago se verifica solo. Mientras tanto, confirme contra el estado de cuenta la fecha y el monto reales (la fecha propuesta es el último día de ${periodo} y el monto es lo que quedó sin liquidar).` };
    }
    const desde = periodo ? `${periodo}-01` : "0000-00-00";
    const candidatas = lineas.filter(l => !usadas.has(l.id) && mios.some(e => e.id === l.extracto_id) && Number(l.monto) < 0
      && Math.abs(Math.abs(Number(l.monto)) - monto) <= TOLERANCIA && String(l.fecha) >= desde).sort((x, y) => String(x.fecha).localeCompare(String(y.fecha)) || x.id - y.id);
    const cubre = mios.map(e => `${e.diario} (${e.desde || "?"} a ${e.hasta || "?"})`).join("; ");
    if (!candidatas.length) {
      resumen.noAparecen++;
      return { ...a, pago: { estado: "no-aparece", extractos: mios.length },
        aviso: `No aparece una salida de ₡${colones(monto)} en los extractos cargados de esta compañía — ${cubre}. Antes de aprobar, confirme que de verdad no esté pagado: ` +
          (esDeHacienda(a) ? "pudo cancelarse con créditos fiscales o saldos a favor (se puede verificar en la OVi / TRIBU-CR con el plugin de Hacienda), o pagarse" : "pudo pagarse") +
          " desde una cuenta cuyo extracto falta cargar. Si no está pagado, la fecha propuesta es el último día del mes: cámbiela por la real al pagar." };
    }
    const l = candidatas[0], e = mios.find(x => x.id === l.extracto_id), banco = cuentasDeBanco.get(e.diario_id) || (e.cuenta_id ? { cuentaId: e.cuenta_id, cuenta: e.diario } : null);
    usadas.add(l.id); resumen.hallados++;
    const nuevas = a.lineas.map((x, i) => i !== iPago ? x : { ...x, ...(banco ? { cuentaId: banco.cuentaId, cuenta: banco.cuenta } : {}), descripcion: `Pago ${l.fecha}${l.descripcion ? `: ${String(l.descripcion).slice(0, 80)}` : ""}`,
      fuente: `pago hallado en el extracto de ${e.diario} del ${l.fecha}`, extractoLineas: [l.id] });
    return { ...a, fecha: l.fecha, lineas: nuevas, ...(banco ? { diarioId: e.diario_id, diario: e.diario } : {}), porDefinir: nuevas.some(x => !x.cuentaId),
      pago: { estado: "hallado", fecha: l.fecha, monto: Math.abs(Number(l.monto)), diario: e.diario, linea: l.id, otras: candidatas.length - 1 },
      aviso: `Pago hallado en el extracto de ${e.diario}: ${l.fecha}, ₡${colones(Math.abs(Number(l.monto)))}${l.descripcion ? ` («${String(l.descripcion).slice(0, 80)}»)` : ""}. La fecha y el banco del asiento salen de ahí.` +
        (Math.abs(Math.abs(Number(l.monto)) - monto) > 0.005 ? ` En libros quedan ₡${colones(monto)} sin liquidar: la diferencia de céntimos con el banco no se ajusta sola.` : "") +
        (candidatas.length > 1 ? ` Hay ${candidatas.length - 1} movimiento(s) más por el mismo monto: confirme que este es el que corresponde.` : "") };
  });
  return { asientos: out, resumen };
}

// Error 49: qué estados de cuenta faltan para verificar los pagos del periodo. bancos: diarios de banco por compañía
// [{ id, nombre, companiaId }]; pendientes: asientos de Cierre por decidir [{ compania_id, compania, mes }].
export function extractosFaltantes(pendientes, bancos, extractos) {
  const porCia = new Map();
  for (const a of pendientes) {
    if (!a.mes) continue;
    const x = porCia.get(a.compania_id) || { companiaId: a.compania_id, compania: a.compania, meses: new Set() };
    x.meses.add(a.mes); porCia.set(a.compania_id, x);
  }
  const faltan = [];
  for (const c of porCia.values()) {
    const mios = bancos.filter(b => b.companiaId === c.companiaId);
    for (const mes of [...c.meses].sort()) {
      // el pago de lo que quedó de ese mes se hace en ese mes o después: sirve un extracto que llegue al menos a ese mes
      const sin = mios.filter(b => !extractos.some(e => e.diario_id === b.id && (!e.hasta || e.hasta >= `${mes}-01`))).map(b => b.nombre);
      if (!mios.length) faltan.push({ companiaId: c.companiaId, compania: c.compania, mes, bancos: [], sinBancos: true });
      else if (sin.length) faltan.push({ companiaId: c.companiaId, compania: c.compania, mes, bancos: sin, de: mios.length });
    }
  }
  return { companias: porCia.size, faltan: faltan.sort((a, b) => String(a.compania).localeCompare(String(b.compania)) || a.mes.localeCompare(b.mes)) };
}
