export class DomainError extends Error {
  constructor(
    public code: string,
    public status = 400,
    public field?: string,
  ) {
    super(code);
  }
}
export const notFound = () => new DomainError("not_found", 404);
export const forbidden = () => new DomainError("forbidden", 403);
