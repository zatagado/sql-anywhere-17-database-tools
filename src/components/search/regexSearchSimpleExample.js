function* infiniteTask() {
  try {
    let count = 0;
    while (true) {
      yield count++;
    }
  } finally {
    console.log("Coroutine cleaned up and stopped.");
  }
}

const task = infiniteTask();

console.log(task.next().value); // 0
console.log(task.next().value); // 1

// Stop the coroutine early
console.log(task.return("Stopped early")); // Logs cleanup, returns { value: "Stopped early", done: true }
console.log(task.next()); // { value: undefined, done: true }

class TaskRunner {
  // Store the active generator instance so we can stop it later
  private activeRoutine: Generator<string, void, unknown> | null = null;

  // 1. Define the coroutine using a generator method (*)
  private *dataStreamRoutine(): Generator<string, void, unknown> {
    try {
      yield "Step 1: Initializing...";
      yield "Step 2: Fetching data...";
      yield "Step 3: Processing...";
      yield "Step 4: Complete!";
    } finally {
      // Always runs when the coroutine finishes naturally OR is stopped early
      console.log("Cleanup: Coroutine terminated.");
      this.activeRoutine = null;
    }
  }

  public start(): void {
    // Prevent overlapping coroutines by stopping any existing one first
    this.stop();
    this.activeRoutine = this.dataStreamRoutine();
  }

  public step(): string | void {
    if (!this.activeRoutine) {
      console.log("No active coroutine.");
      return;
    }

    // Advance to the next 'yield' and get its value
    const result = this.activeRoutine.next();

    if (result.done) {
      this.activeRoutine = null;
      return;
    }

    return result.value;
  }

  // 2. Stop the coroutine externally
  public stop(): void {
    if (this.activeRoutine) {
      // .return() immediately terminates the generator and jumps to 'finally'
      this.activeRoutine.return();
      this.activeRoutine = null;
    }
  }
}

// --- Usage ---
const runner = new TaskRunner();
runner.start();

console.log(runner.step()); // "Step 1: Initializing..."
console.log(runner.step()); // "Step 2: Fetching data..."

runner.stop();              // Logs: "Cleanup: Coroutine terminated."
console.log(runner.step()); // Logs: "No active coroutine."

