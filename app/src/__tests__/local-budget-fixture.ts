import { TaskUsageBudget } from '../api/taskUsageBudget';

export function isolateLocalBudgetAdmission(): void {
  TaskUsageBudget.prototype.reservationContext = function () { return { id: this.id }; };
}
