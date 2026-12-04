import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/db/queries";

async function activeTimers() {
  const now = Date.now();
  const rows = await prisma.desktopTimer.findMany({
    where: { endTime: { gt: new Date(now) } }, orderBy: { endTime: "asc" },
  });
  return rows.map(row => ({
    ...row, endTime: row.endTime.getTime(),
    remaining: Math.ceil((row.endTime.getTime() - now) / 1000),
  }));
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action, minutes, seconds, label, timerId } = body;

    switch (action) {
      case "create": {
        const duration = (minutes || 0) * 60 * 1000 + (seconds || 0) * 1000;
        if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(new Date(Date.now() + duration).getTime())) {
          return NextResponse.json({ error: "Duration required" }, { status: 400 });
        }

        const timer = await prisma.desktopTimer.create({ data: {
          endTime: new Date(Date.now() + duration),
          label: label || `Timer for ${minutes || 0}m${seconds || 0}s`,
          isAlarm: false,
        } });
        return NextResponse.json({ success: true, timer: { ...timer, endTime: timer.endTime.getTime() } });
      }

      case "alarm": {
        const [hours, mins] = (label || "").split(":").map(Number);
        if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(label || "")) {
          return NextResponse.json({ error: "Time format should be HH:MM" }, { status: 400 });
        }

        const now = new Date();
        const alarmTime = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, mins);

        if (alarmTime.getTime() < now.getTime()) {
          alarmTime.setDate(alarmTime.getDate() + 1); // Tomorrow
        }

        const alarm = await prisma.desktopTimer.create({ data: {
          endTime: alarmTime,
          label: `Alarm for ${hours}:${mins.toString().padStart(2, "0")}`,
          isAlarm: true,
        } });
        return NextResponse.json({ success: true, alarm: { ...alarm, endTime: alarm.endTime.getTime() } });
      }

      case "list": {
        return NextResponse.json({ success: true, timers: await activeTimers() });
      }

      case "cancel": {
        if (!timerId) {
          // Cancel all
          await prisma.desktopTimer.deleteMany();
          return NextResponse.json({ success: true, message: "All timers cancelled" });
        }
        await prisma.desktopTimer.deleteMany({ where: { id: timerId } });
        return NextResponse.json({ success: true });
      }

      case "check": {
        const due = await prisma.$transaction(async tx => {
          const where = { endTime: { lte: new Date() } };
          const rows = await tx.desktopTimer.findMany({ where, orderBy: { endTime: "asc" } });
          await tx.desktopTimer.deleteMany({ where });
          return rows;
        });
        return NextResponse.json({ success: true, triggered: due.map(row => row.label),
          due: due.map(row => ({ label: row.label, dueAt: row.endTime, lateBySeconds: Math.floor((Date.now() - row.endTime.getTime()) / 1000) })) });
      }

      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (error) {
    console.error("Timer API error:", error);
    return NextResponse.json(
      { error: "Timer command failed", details: String(error) },
      { status: 500 }
    );
  }
}

export async function GET() {
  const timers = (await activeTimers()).map(row => ({ ...row, remainingSeconds: row.remaining }));
  return NextResponse.json({ success: true, timers });
}
