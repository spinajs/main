import { BaseController, BasePath, Body, Created, Get, Ok, Post, Public } from '@spinajs/http';
import { CreateTodoDto } from '../dto/CreateTodoDto.js';
import { Todo } from '../models/Todo.js';

const view = (todo: Todo) => ({ id: todo.Id, title: todo.Title });

@BasePath('todos')
@Public('Starter API without authentication: replace with @Access once @spinajs/authz-http is installed')
export class TodoController extends BaseController {
  @Get('/')
  public async list() {
    const todos = await Todo.all();
    return new Ok(todos.map(view));
  }

  @Post('/')
  public async create(@Body() dto: CreateTodoDto) {
    const todo = await Todo.create({ Title: dto.title });
    return new Created(view(todo));
  }
}
