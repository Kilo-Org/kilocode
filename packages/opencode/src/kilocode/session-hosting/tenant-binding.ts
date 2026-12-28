const personal = Symbol("kilocode.hosted.personal")

export function markPersonal<T extends object>(input: T): T {
  Object.defineProperty(input, personal, { value: true })
  return input
}

export function isPersonal(input: object) {
  return Reflect.get(input, personal) === true
}
