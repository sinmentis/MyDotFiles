import { loadJoinSession } from "./sdk.mjs";
import {
    EVENT_TYPES,
    SCHEDULE_EVENT_TYPES,
    StatusController,
    TmuxStatus,
} from "./status.mjs";

const joinSession = await loadJoinSession();
const session = await joinSession();

function isRecurringSchedule(schedule) {
    return schedule.recurring === true
        || schedule.selfPaced === true
        || schedule.cron !== undefined
        || schedule.intervalMs !== undefined;
}

if (process.env.TMUX && process.env.TMUX_PANE) {
    const reportError = async (error) => {
        const message = `tmux-status: ${error.stderr?.trim() || error.message}`;
        try {
            await session.log(message, { level: "warning" });
        } catch (logError) {
            console.error(`${message}; could not notify the session: ${logError.message}`);
        }
    };
    const controller = new StatusController(new TmuxStatus(process.env.TMUX_PANE), {
        onError: reportError,
    });
    await controller.start();
    const unsubscribe = EVENT_TYPES.map((type) => session.on(type, (event) => {
        controller.handle(event);
    }));
    const recurringSchedules = new Set();
    const scheduleChanges = new Map();
    const applyScheduleEvent = (event) => {
        let id;
        let recurring;
        if (event.type === "session.schedule_created") {
            ({ id } = event.data);
            recurring = isRecurringSchedule(event.data);
        } else if (event.type === "session.schedule_cancelled") {
            ({ id } = event.data);
            recurring = false;
        } else {
            ({ id } = event.data);
            recurring = true;
        }
        scheduleChanges.set(id, recurring);
        if (recurring) {
            recurringSchedules.add(id);
        } else {
            recurringSchedules.delete(id);
        }
        controller.setRecurringSchedule(recurringSchedules.size > 0);
    };
    const unsubscribeSchedules = SCHEDULE_EVENT_TYPES.map((type) => session.on(type, applyScheduleEvent));
    try {
        const { entries } = await session.rpc.schedule.list();
        recurringSchedules.clear();
        for (const entry of entries) {
            if (isRecurringSchedule(entry)) {
                recurringSchedules.add(entry.id);
            }
        }
        for (const [id, recurring] of scheduleChanges) {
            if (recurring) {
                recurringSchedules.add(id);
            } else {
                recurringSchedules.delete(id);
            }
        }
        scheduleChanges.clear();
        controller.setRecurringSchedule(recurringSchedules.size > 0);
    } catch (error) {
        await reportError(error);
    }
    const shutdown = async () => {
        unsubscribe.forEach((remove) => remove());
        unsubscribeSchedules.forEach((remove) => remove());
        await controller.stop();
        await session.disconnect();
    };
    for (const signal of ["SIGINT", "SIGTERM"]) {
        process.once(signal, () => {
            shutdown().then(() => process.exit(0), (error) => {
                console.error(`tmux-status: ${error.message}`);
                process.exit(1);
            });
        });
    }
}
