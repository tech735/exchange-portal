import { format, parseISO } from 'date-fns';
import { type Ticket, type SpecialCase, DELIVERY_ZONE_LABELS, NOTIFICATION_CHANNEL_LABELS, SHIPMENT_STATUS_LABELS, SPECIAL_CASE_TYPE_LABELS } from '@/types/database';
import { type ShopifyOrder } from '@/services/shopify';
import { DELIVERY_CHECK_LABELS, type DailyReportRow, type ShipmentStats, type TrackedShipment } from '@/lib/shipmentTracking';
import type { StockRow } from '@/lib/stock';

interface ExportData {
  'Ticket ID': string;
  'Order ID': string;
  'Customer Name': string;
  'Customer Phone': string;
  'Student Name': string;
  'Student Grade': string;
  'Student Section': string;
  'School Name': string;
  'Reason Code': string;
  'Reason Notes': string;
  'Stage': string;
  'Status': string;
  'Return Items': string;
  'Exchange Items': string;
  'Notes': string;
  'SLA Breached': string;
  'Created At': string;
  'Lodged At': string;
  'Warehouse Received At': string;
  'Warehouse Approved At': string;
  'Exchange Completed At': string;
  'Sent to Invoicing At': string;
  'Payment Collected': string;
  'Invoiced At': string;
  'Closed At': string;
  'Updated At': string;
}

export function exportTicketsToCSV(tickets: Ticket[]): void {
  if (tickets.length === 0) {
    alert('No tickets to export');
    return;
  }

  const exportData: ExportData[] = tickets.map(ticket => {
    // Format return items
    const returnItems = ticket.return_items.map(item => 
      `${item.product_name} (SKU: ${item.sku}, Size: ${item.size}, Qty: ${item.qty})`
    ).join(' | ');

    // Format exchange items
    const exchangeItems = ticket.exchange_items.map(item => 
      `${item.product_name} (SKU: ${item.sku}, Size: ${item.size}, Qty: ${item.qty})`
    ).join(' | ');

    return {
      'Ticket ID': ticket.id,
      'Order ID': ticket.order_id,
      'Customer Name': ticket.customer_name,
      'Customer Phone': ticket.customer_phone,
      'Student Name': ticket.student_name || '',
      'Student Grade': ticket.student_grade || '',
      'Student Section': ticket.student_section || '',
      'School Name': ticket.school_name || '',
      'Reason Code': ticket.reason_code,
      'Reason Notes': ticket.reason_notes || '',
      'Stage': ticket.stage,
      'Status': ticket.status,
      'Return Items': returnItems,
      'Exchange Items': exchangeItems,
      'Notes': ticket.notes || '',
      'SLA Breached': ticket.sla_breached ? 'Yes' : 'No',
      'Created At': ticket.created_at ? new Date(ticket.created_at).toLocaleString() : '',
      'Lodged At': ticket.lodged_at ? new Date(ticket.lodged_at).toLocaleString() : '',
      'Warehouse Received At': ticket.warehouse_received_at ? new Date(ticket.warehouse_received_at).toLocaleString() : '',
      'Warehouse Approved At': ticket.warehouse_approved_at ? new Date(ticket.warehouse_approved_at).toLocaleString() : '',
      'Exchange Completed At': ticket.exchange_completed_at ? new Date(ticket.exchange_completed_at).toLocaleString() : '',
      'Sent to Invoicing At': ticket.sent_to_invoicing_at ? new Date(ticket.sent_to_invoicing_at).toLocaleString() : '',
      'Payment Collected': ticket.sent_to_invoicing_at ? 'Yes' : 'No',
      'Invoiced At': ticket.invoicing_done_at ? new Date(ticket.invoicing_done_at).toLocaleString() : '',
      'Closed At': ticket.closed_at ? new Date(ticket.closed_at).toLocaleString() : '',
      'Updated At': ticket.updated_at ? new Date(ticket.updated_at).toLocaleString() : '',
    };
  });

  // Convert to CSV
  const headers = Object.keys(exportData[0]) as (keyof ExportData)[];
  const csvContent = [
    headers.join(','),
    ...exportData.map(row => 
      headers.map(header => {
        const value = row[header];
        // Escape quotes and commas in the value
        const escapedValue = String(value).replace(/"/g, '""');
        return `"${escapedValue}"`;
      }).join(',')
    )
  ].join('\n');

  // Create and download CSV file
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.setAttribute('href', url);
  link.setAttribute('download', `tickets-export-${new Date().toISOString().split('T')[0]}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportOrdersToCSV(orders: ShopifyOrder[]): void {
  if (orders.length === 0) {
    alert('No orders to export');
    return;
  }

  const exportData = orders.map(order => ({
    'Order': order.name,
    'Date': order.created_at ? new Date(order.created_at).toLocaleString() : '',
    'Customer': [order.customer?.first_name, order.customer?.last_name].filter(Boolean).join(' '),
    'Email': order.email || '',
    'Phone': order.phone || '',
    'Total': `${order.currency} ${order.total_price}`,
    'Payment Status': order.financial_status || '',
    'Fulfillment Status': order.fulfillment_status || 'unfulfilled',
    'Items': order.line_items.reduce((sum, item) => sum + item.quantity, 0),
  }));

  const headers = Object.keys(exportData[0]) as (keyof typeof exportData[number])[];
  const csvContent = [
    headers.join(','),
    ...exportData.map(row =>
      headers.map(header => {
        const escapedValue = String(row[header]).replace(/"/g, '""');
        return `"${escapedValue}"`;
      }).join(',')
    )
  ].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.setAttribute('href', url);
  link.setAttribute('download', `orders-export-${new Date().toISOString().split('T')[0]}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// Shipment tracker workbook: the tracker rows (same columns as the old
// "Ecom Order Tracker" sheet), the day-by-day report and the headline numbers.
// exceljs is loaded only when someone downloads.
export type ShipmentSheet = 'shipments' | 'daily' | 'summary';

export async function exportShipmentsToExcel({
  shipments,
  daily,
  stats,
  sheets = ['shipments', 'daily', 'summary'],
  fileFormat = 'xlsx',
  filename,
}: {
  shipments: TrackedShipment[];
  daily: DailyReportRow[];
  stats: ShipmentStats;
  sheets?: ShipmentSheet[];
  fileFormat?: 'xlsx' | 'csv';
  filename?: string;
}): Promise<void> {
  const day = (value: string | null) => (value ? format(parseISO(value), 'dd/MMM/yyyy') : '');
  const base = filename || `shipment-tracker-${new Date().toISOString().split('T')[0]}`;

  if (fileFormat === 'csv') {
    const header = ['Order No.', 'Order Date', 'Customer Name', 'Phone', 'Email', 'City', 'Delivery Zone', 'Courier', 'AWB No.', 'Pickup Date', 'Expected Delivery', 'Delivered Date', 'Shipment Status', 'Days in Transit', 'Delivery Check', 'Days Delayed', 'Customer Notified', 'Notified On', 'Notified Via', 'Notes'];
    const cell = (v: unknown) => {
      let t = v === null || v === undefined ? '' : String(v);
      if (/^[=+\-@]/.test(t)) t = "'" + t; // stop spreadsheet formula injection
      return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const lines = shipments.map((s) => [
      s.shipment_ref, day(s.order_date), s.customer_name, s.customer_phone, s.customer_email, s.city, DELIVERY_ZONE_LABELS[s.delivery_zone],
      s.courier, s.awb_number, day(s.pickup_date), day(s.expectedDelivery), s.status === 'DELIVERED' ? day(s.delivered_date) : '',
      SHIPMENT_STATUS_LABELS[s.status], s.daysInTransit ?? '', DELIVERY_CHECK_LABELS[s.check], s.daysDelayed ?? '',
      s.customer_notified ? 'Yes' : 'No', day(s.notified_on), s.notified_via ? NOTIFICATION_CHANNEL_LABELS[s.notified_via] : '', s.notes,
    ].map(cell).join(','));
    downloadBlob(new Blob(['﻿' + [header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' }), `${base}.csv`);
    return;
  }

  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();

  const addSheet = (name: string, columns: { header: string; key: string; width: number }[], rows: Record<string, unknown>[]) => {
    const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = columns;
    sheet.addRows(rows);
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
    return sheet;
  };

  if (sheets.includes('shipments')) addSheet(
    'Shipments',
    [
      { header: 'Order No.', key: 'ref', width: 18 },
      { header: 'Order Date', key: 'orderDate', width: 13 },
      { header: 'Customer Name', key: 'customer', width: 22 },
      { header: 'Phone', key: 'phone', width: 15 },
      { header: 'Email', key: 'email', width: 28 },
      { header: 'City', key: 'city', width: 16 },
      { header: 'Delivery Zone', key: 'zone', width: 14 },
      { header: 'Courier', key: 'courier', width: 12 },
      { header: 'AWB No.', key: 'awb', width: 16 },
      { header: 'Pickup Date', key: 'pickup', width: 13 },
      { header: 'Expected Delivery', key: 'expected', width: 16 },
      { header: 'Delivered Date', key: 'delivered', width: 14 },
      { header: 'Shipment Status', key: 'status', width: 16 },
      { header: 'Days in Transit', key: 'transit', width: 14 },
      { header: 'Delivery Check', key: 'check', width: 20 },
      { header: 'Days Delayed', key: 'delayed', width: 12 },
      { header: 'Customer Notified', key: 'notified', width: 16 },
      { header: 'Notified On', key: 'notifiedOn', width: 13 },
      { header: 'Notified Via', key: 'notifiedVia', width: 12 },
      { header: 'Notes', key: 'notes', width: 40 },
    ],
    shipments.map((s) => ({
      ref: s.shipment_ref,
      orderDate: day(s.order_date),
      customer: s.customer_name || '',
      phone: s.customer_phone || '',
      email: s.customer_email || '',
      city: s.city || '',
      zone: DELIVERY_ZONE_LABELS[s.delivery_zone],
      courier: s.courier || '',
      awb: s.awb_number || '',
      pickup: day(s.pickup_date),
      expected: day(s.expectedDelivery),
      delivered: s.status === 'DELIVERED' ? day(s.delivered_date) : '',
      status: SHIPMENT_STATUS_LABELS[s.status],
      transit: s.daysInTransit ?? '',
      check: DELIVERY_CHECK_LABELS[s.check],
      delayed: s.daysDelayed ?? '',
      notified: s.customer_notified ? 'Yes' : 'No',
      notifiedOn: day(s.notified_on),
      notifiedVia: s.notified_via ? NOTIFICATION_CHANNEL_LABELS[s.notified_via] : '',
      notes: s.notes || '',
    }))
  );

  if (sheets.includes('daily')) addSheet(
    'Daily Report',
    [
      { header: 'Date', key: 'date', width: 13 },
      { header: 'Orders Placed', key: 'placed', width: 14 },
      { header: 'Picked Up', key: 'pickedUp', width: 11 },
      { header: 'Picked Up Late', key: 'pickedUpLate', width: 15 },
      { header: 'Delivered', key: 'delivered', width: 11 },
      { header: 'Delivered On Time', key: 'onTime', width: 17 },
      { header: 'Delivered Late', key: 'late', width: 14 },
      { header: 'Returns', key: 'returns', width: 10 },
    ],
    daily.map((r) => ({
      date: day(r.date),
      placed: r.placed,
      pickedUp: r.pickedUp,
      pickedUpLate: r.pickedUpLate,
      delivered: r.delivered,
      onTime: r.deliveredOnTime,
      late: r.deliveredLate,
      returns: r.returns,
    }))
  );

  const fixed = (value: number | null) => (value === null ? '' : Number(value.toFixed(1)));
  if (sheets.includes('summary')) addSheet(
    'Summary',
    [
      { header: 'Metric', key: 'metric', width: 30 },
      { header: 'Value', key: 'value', width: 12 },
    ],
    [
      ['Total orders', stats.total],
      ["Today's orders", stats.todaysOrders],
      ['Awaiting pickup', stats.awaitingPickup],
      ['Pickup delayed', stats.pickupDelayed],
      ['On track', stats.onTrack],
      ['Out for delivery', stats.outForDelivery],
      ['Delayed – notify now', stats.delayedNotify],
      ['Delayed – notified', stats.delayedNotified],
      ['Escalated – RTO review', stats.escalated],
      ['Delivered on time', stats.deliveredOnTime],
      ['Delivered late', stats.deliveredLate],
      ['RTO', stats.rto],
      ['On-time %', stats.onTimePercent === null ? '' : `${stats.onTimePercent}%`],
      ['Avg days to deliver (NCR)', fixed(stats.avgDaysNcr)],
      ['Avg days to deliver (Outside NCR)', fixed(stats.avgDaysOutside)],
    ].map(([metric, value]) => ({ metric, value }))
  );

  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${base}.xlsx`);
}

// Excel stores dates without a timezone; keep the local (IST) calendar day.
function asDate(value: string | null | undefined) {
  if (!value) return null;
  const d = value.length === 10 ? parseISO(value) : new Date(value);
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

// Exchanges list as an Excel sheet, newest first. Dates are real Excel dates
// (not text) so the columns sort and filter by day.
export async function exportTicketsToExcel(tickets: Ticket[]): Promise<void> {
  const items = (list: Ticket['return_items']) =>
    list.map((item) => `${item.product_name} (SKU: ${item.sku}, Size: ${item.size}, Qty: ${item.qty})`).join(' | ');
  const dateCol = (header: string, key: string) => ({ header, key, width: 14, style: { numFmt: 'dd-mmm-yyyy' } });

  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Exchanges', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    dateCol('Date', 'created'),
    { header: 'Ticket ID', key: 'id', width: 14 },
    { header: 'Order ID', key: 'order', width: 16 },
    { header: 'Customer Name', key: 'customer', width: 22 },
    { header: 'Customer Phone', key: 'phone', width: 15 },
    { header: 'Student Name', key: 'student', width: 20 },
    { header: 'Student Grade', key: 'grade', width: 12 },
    { header: 'Student Section', key: 'section', width: 12 },
    { header: 'School Name', key: 'school', width: 24 },
    { header: 'Reason Code', key: 'reason', width: 16 },
    { header: 'Reason Notes', key: 'reasonNotes', width: 30 },
    { header: 'Stage', key: 'stage', width: 20 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Return Items', key: 'returnItems', width: 40 },
    { header: 'Exchange Items', key: 'exchangeItems', width: 40 },
    { header: 'Notes', key: 'notes', width: 30 },
    { header: 'SLA Breached', key: 'sla', width: 12 },
    dateCol('Lodged On', 'lodged'),
    dateCol('Warehouse Received On', 'received'),
    dateCol('Warehouse Approved On', 'approved'),
    dateCol('Exchange Completed On', 'completed'),
    dateCol('Sent to Invoicing On', 'toInvoicing'),
    { header: 'Payment Collected', key: 'paid', width: 16 },
    dateCol('Invoiced On', 'invoiced'),
    dateCol('Closed On', 'closed'),
    dateCol('Updated On', 'updated'),
  ];
  sheet.addRows([...tickets]
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
    .map((t) => ({
      created: asDate(t.created_at),
      id: t.id,
      order: t.order_id,
      customer: t.customer_name,
      phone: t.customer_phone,
      student: t.student_name || '',
      grade: t.student_grade || '',
      section: t.student_section || '',
      school: t.school_name || '',
      reason: t.reason_code,
      reasonNotes: t.reason_notes || '',
      stage: t.stage,
      status: t.status,
      returnItems: items(t.return_items),
      exchangeItems: items(t.exchange_items),
      notes: t.notes || '',
      sla: t.sla_breached ? 'Yes' : 'No',
      lodged: asDate(t.lodged_at),
      received: asDate(t.warehouse_received_at),
      approved: asDate(t.warehouse_approved_at),
      completed: asDate(t.exchange_completed_at),
      toInvoicing: asDate(t.sent_to_invoicing_at),
      paid: t.sent_to_invoicing_at ? 'Yes' : 'No',
      invoiced: asDate(t.invoicing_done_at),
      closed: asDate(t.closed_at),
      updated: asDate(t.updated_at),
    })));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };

  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `exchanges-${new Date().toISOString().split('T')[0]}.xlsx`);
}

// Open cases, resolved cases, or both as separate sheets, newest first. Dates
// are real Excel dates (not text) so the columns sort and filter by day.
export type CaseExportScope = 'open' | 'resolved' | 'all';

export async function exportCasesToExcel({
  cases,
  scope = 'all',
  stageLabel,
  ownerName,
}: {
  cases: SpecialCase[];
  scope?: CaseExportScope;
  stageLabel: (c: SpecialCase) => string;
  ownerName: (id: string | null | undefined) => string;
}): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sorted = [...cases].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const dateCol = (header: string, key: string) => ({ header, key, width: 13, style: { numFmt: 'dd-mmm-yyyy' } });

  const sheets = ([['Open', 'OPEN'], ['Resolved', 'RESOLVED']] as const)
    .filter(([, status]) => scope === 'all' || status === scope.toUpperCase());
  for (const [name, status] of sheets) {
    const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = [
      dateCol('Date', 'created'),
      { header: 'Order No.', key: 'order', width: 18 },
      { header: 'Type', key: 'type', width: 11 },
      { header: 'Stage', key: 'stage', width: 20 },
      { header: 'Issue', key: 'issue', width: 40 },
      { header: 'Next Step / Action Taken', key: 'action', width: 36 },
      { header: 'Latest Update', key: 'latest', width: 36 },
      { header: 'AWB No.', key: 'awb', width: 16 },
      { header: 'Owner', key: 'owner', width: 18 },
      { header: 'Last Edited By', key: 'editedBy', width: 18 },
      dateCol('Last Updated', 'updated'),
      ...(status === 'RESOLVED' ? [dateCol('Resolved On', 'resolved')] : []),
    ];
    sheet.addRows(sorted
      .filter((c) => c.status === status)
      .map((c) => ({
        created: asDate(c.created_at),
        order: c.order_name,
        type: SPECIAL_CASE_TYPE_LABELS[c.case_type],
        stage: stageLabel(c),
        issue: c.issue,
        action: c.action_taken || '',
        latest: c.latest_update || '',
        awb: c.awb_number || '',
        owner: ownerName(c.owner_id),
        editedBy: c.updated_by || '',
        updated: asDate(c.updated_at),
        resolved: asDate(c.resolved_on),
      })));
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };
  }

  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `cases-${scope === 'all' ? '' : `${scope}-`}${new Date().toISOString().split('T')[0]}.xlsx`);
}

// Sizes out of stock at the ecom (home) store, with every other outlet's stock
// alongside, nearest first. Outlets that have it are shaded green.
export async function exportOutOfStockToExcel({ rows, stores }: {
  rows: StockRow[];
  /** Other outlets, nearest first; empty when other stores' stock isn't loaded. */
  stores: { id: string; name: string }[];
}): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Out of stock', { views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }] });
  sheet.columns = [
    { header: 'Title', key: 'title', width: 44 },
    { header: 'SKU', key: 'sku', width: 20 },
    { header: 'In stock in Ecom', key: 'home', width: 16 },
    ...stores.map((s) => ({ header: s.name, key: `loc_${s.id}`, width: Math.min(Math.max(s.name.length + 2, 12), 28) })),
  ];
  const sorted = [...rows].sort((a, b) => a.category.localeCompare(b.category) || a.productName.localeCompare(b.productName) || a.position - b.position);
  for (const r of sorted) {
    const at = new Map(r.stores.map((s) => [s.id, s.stock]));
    const row = sheet.addRow({
      title: r.variant && r.variant !== 'Standard' ? `${r.productName} - ${r.variant}` : r.productName,
      sku: r.sku,
      home: r.stock,
      ...Object.fromEntries(stores.map((s) => [`loc_${s.id}`, at.get(s.id) ?? 0])),
    });
    row.getCell('home').font = { color: { argb: 'FFC0392B' }, bold: true };
    for (const s of stores) {
      if ((at.get(s.id) ?? 0) > 0) row.getCell(`loc_${s.id}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE3F4E8' } };
    }
  }
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };

  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `out-of-stock-${new Date().toISOString().split('T')[0]}.xlsx`);
}

function downloadBlob(blob: Blob, name: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.setAttribute('href', url);
  link.setAttribute('download', name);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
