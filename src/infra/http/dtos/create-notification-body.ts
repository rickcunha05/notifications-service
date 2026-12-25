import { IsNotEmpty, IsString, Length } from "class-validator";

export class CreateNotificationBody {
    @IsNotEmpty()
    @IsString()
    recipientId: string;

    @IsNotEmpty()
    @Length(5, 240)
    content: string;

    @IsNotEmpty()
    category: string;
}