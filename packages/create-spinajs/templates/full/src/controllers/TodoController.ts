import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, Body, Created, Get, Ok, Post } from '@spinajs/http';
import { CreateTodoDto } from '../dto/CreateTodoDto.js';
import { Todo } from '../models/Todo.js';

const view = (todo: Todo) => ({ id: todo.Id, title: todo.Title });

@BasePath('todos')
export class TodoController extends BaseController {
  @Get('/')
  @Access('todo:list')
  public async list() {
    const todos = await Todo.all();
    return new Ok(todos.map(view));
  }

  @Post('/')
  @Access('todo:create')
  public async create(@Body() dto: CreateTodoDto) {
    const todo = await Todo.create({ Title: dto.title });
    return new Created(view(todo));
  }
}
