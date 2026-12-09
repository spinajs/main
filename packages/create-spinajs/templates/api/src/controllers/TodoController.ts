import { BaseController, BasePath, Body, Created, Get, Ok, Post, Public } from '@spinajs/http';
import { CreateTodoDto } from '../dto/CreateTodoDto.js';

interface Todo {
  id: number;
  title: string;
}

@BasePath('todos')
@Public('Starter API without authentication: replace with @Access once @spinajs/authz-http is installed')
export class TodoController extends BaseController {
  private readonly todos: Todo[] = [];

  @Get('/')
  public list() {
    return new Ok(this.todos);
  }

  @Post('/')
  public create(@Body() dto: CreateTodoDto) {
    const todo = { id: this.todos.length + 1, title: dto.title };
    this.todos.push(todo);
    return new Created(todo);
  }
}
