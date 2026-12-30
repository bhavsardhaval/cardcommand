const ScheduleEngine = {
  _clampedDate(year, monthIndex, day) {
    const lastDay = new Date(year, monthIndex + 1, 0).getDate();
    return new Date(year, monthIndex, Math.min(day, lastDay));
  },

  _toISO(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  },

  _fmtShort(d) {
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
  },

  getScheduleInfo(billDay, graceDays) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    // Most recent statement generated on or before today
    let lastStmt = this._clampedDate(today.getFullYear(), today.getMonth(), billDay);
    if (lastStmt > today) {
      lastStmt = this._clampedDate(today.getFullYear(), today.getMonth() - 1, billDay);
    }

    // Cycle start is the day after the prior month's statement
    const prevStmt = this._clampedDate(lastStmt.getFullYear(), lastStmt.getMonth() - 1, billDay);
    const cycleStart = new Date(prevStmt);
    cycleStart.setDate(cycleStart.getDate() + 1);

    // Due date for the generated statement
    let dueDate = new Date(lastStmt);
    dueDate.setDate(dueDate.getDate() + Number(graceDays));

    // If that due date has already passed, compute next upcoming cycle's due date
    if (dueDate < today) {
      const nextStmt = this._clampedDate(lastStmt.getFullYear(), lastStmt.getMonth() + 1, billDay);
      dueDate = new Date(nextStmt);
      dueDate.setDate(dueDate.getDate() + Number(graceDays));
    }

    const daysLeft = Math.round((dueDate - today) / 86400000);

    return {
      lastStmtISO: this._toISO(lastStmt),
      stmtLabel: this._fmtShort(lastStmt),
      dueLabel: this._fmtShort(dueDate),
      cycleLabel: `${this._fmtShort(cycleStart)} – ${this._fmtShort(lastStmt)}`,
      daysLeft
    };
  },

  getStatementCycles(billDay, graceDays, count = 14) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    let lastStmt = this._clampedDate(today.getFullYear(), today.getMonth(), billDay);
    if (lastStmt > today) {
      lastStmt = this._clampedDate(today.getFullYear(), today.getMonth() - 1, billDay);
    }

    const cycles = [];

    // 0: Current Unbilled Cycle (after last statement up to next statement)
    const nextStmt = this._clampedDate(lastStmt.getFullYear(), lastStmt.getMonth() + 1, billDay);
    const unbilledStart = new Date(lastStmt);
    unbilledStart.setDate(unbilledStart.getDate() + 1);
    const nextDue = new Date(nextStmt);
    nextDue.setDate(nextDue.getDate() + Number(graceDays));

    cycles.push({
      key: 'UNBILLED',
      isUnbilled: true,
      label: `Unbilled Cycle (${this._fmtShort(unbilledStart)} – ${this._fmtShort(nextStmt)})`,
      startISO: this._toISO(unbilledStart),
      endISO: '9999-12-31',
      cycleLabel: `${this._fmtShort(unbilledStart)} – ${this._fmtShort(nextStmt)}`,
      stmtLabel: `${this._fmtShort(nextStmt)} (Upcoming)`,
      dueLabel: this._fmtShort(nextDue)
    });

    // 1..count: Billed Monthly Statements (most recent first)
    for (let i = 0; i < count; i++) {
      const stmtDate = this._clampedDate(lastStmt.getFullYear(), lastStmt.getMonth() - i, billDay);
      const prevStmt = this._clampedDate(stmtDate.getFullYear(), stmtDate.getMonth() - 1, billDay);
      const startDate = new Date(prevStmt);
      startDate.setDate(startDate.getDate() + 1);

      const dueDate = new Date(stmtDate);
      dueDate.setDate(dueDate.getDate() + Number(graceDays));

      const monthYear = stmtDate.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
      const cycleLabel = `${this._fmtShort(startDate)} – ${this._fmtShort(stmtDate)}`;

      cycles.push({
        key: this._toISO(stmtDate),
        isUnbilled: false,
        label: `${monthYear} Statement (${cycleLabel})`,
        startISO: this._toISO(startDate),
        endISO: this._toISO(stmtDate),
        cycleLabel,
        stmtLabel: `${this._fmtShort(stmtDate)} ${stmtDate.getFullYear()}`,
        dueLabel: `${this._fmtShort(dueDate)} ${dueDate.getFullYear()}`
      });
    }

    return cycles;
  },

  previewFromInputs(billDay, graceDays) {
    if (!billDay || !graceDays) return 'Next calculated due date: —';
    const info = this.getScheduleInfo(Number(billDay), Number(graceDays));
    return `Last Statement: ${info.stmtLabel} (${info.cycleLabel}) • Due Date: ${info.dueLabel} (${info.daysLeft === 0 ? 'Today' : info.daysLeft + 'd'})`;
  }
};
