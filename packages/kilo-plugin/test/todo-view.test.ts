import { describe, expect, test } from "bun:test"
import { TodoView } from "../src/todo/todo-view"

function item(content: string, status = "pending"): TodoView.Todo {
  return { content, status }
}

const list = (count: number) => Array.from({ length: count }, (_, index) => item(`Task ${index + 1}`))

describe("TodoView.calculate", () => {
  test("shows the full list when todos are first created", () => {
    const after = [item("Inspect files"), item("Implement fix"), item("Run checks")]
    const view = TodoView.calculate([], after)

    expect(view.mode).toBe("full")
    expect(view.todos).toEqual(after)
    expect(view.hiddenBefore).toBe(0)
    expect(view.hiddenAfter).toBe(0)
    expect(view.changed).toBe(3)
  })

  test("shows a compact window around the changed item", () => {
    const before = list(10)
    const after = before.map((todo, index) => (index === 4 ? { ...todo, status: "completed" } : todo))
    const view = TodoView.calculate(before, after)

    expect(view.mode).toBe("compact")
    expect(view.hiddenBefore).toBe(3)
    expect(view.hiddenAfter).toBe(4)
    expect(view.todos.map((todo) => todo.content)).toEqual(["Task 4", "Task 5", "Task 6"])
    expect(view.todos.map((todo) => Boolean(todo.changed))).toEqual([false, true, false])
    expect(view.todos[1]).toMatchObject({ done: true })
  })

  test("shows the full list when all todos are terminal", () => {
    const before = [item("Inspect files", "completed"), item("Implement fix"), item("Run checks")]
    const after = before.map((todo) => ({ ...todo, status: "completed" }))
    const view = TodoView.calculate(before, after)

    expect(view.mode).toBe("full")
    expect(view.todos).toEqual([after[0], { ...after[1], done: true }, { ...after[2], done: true }])
  })

  test("marks todos that just completed or started", () => {
    const before = [item("Inspect files", "in_progress"), item("Implement fix"), item("Run checks")]
    const after = [item("Inspect files", "completed"), item("Implement fix", "in_progress"), item("Run checks")]
    const view = TodoView.calculate(before, after)

    expect(view.todos.map((todo) => [Boolean(todo.done), Boolean(todo.started)])).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ])
  })

  test("shows the full list when todo content is rewritten", () => {
    const before = [item("One"), item("Two"), item("Three"), item("Four")]
    const after = [item("One"), item("Two changed"), item("Three"), item("Four")]
    const view = TodoView.calculate(before, after)

    expect(view.mode).toBe("full")
    expect(view.todos).toEqual(after)
  })

  test("shows the full list when todos are added", () => {
    const before = [item("One"), item("Two"), item("Three")]
    const after = [...before, item("Four")]
    const view = TodoView.calculate(before, after)

    expect(view.mode).toBe("full")
    expect(view.todos).toEqual(after)
  })

  test("shows the full list when nothing changed", () => {
    const before = list(4).map((todo) => item(todo.content, "completed"))
    const view = TodoView.calculate(before, before)

    expect(view.mode).toBe("full")
    expect(view.todos).toEqual(before)
    expect(view.changed).toBe(0)
  })

  test("does not replay markers for duplicate labels on a no-op update", () => {
    const before = [item("Run tests", "completed"), item("Run tests", "pending")]
    const view = TodoView.calculate(before, before)

    expect(view.mode).toBe("full")
    expect(view.todos).toEqual(before)
    expect(view.changed).toBe(0)
    expect(view.todos.some((todo) => todo.done || todo.started)).toBe(false)
  })
})
